"""Real-audio loopback WebSocket disconnect -> immediate reconnect probe in hands-free mode.

Verifies end-to-end on a single live ws_server.py instance (hands_free=True,
HANDS_FREE_ECHO_DEFAULTS: MDF EchoCancelIn, VS_VAD_STOP_SECS=0.3, BotSpeechMonitor,
AcousticBargeIn, SpeakStateBridge, real local CPU Silero VAD + faster-whisper +
llama.cpp + Piper TTS) that abrupt client disconnect mid-TTS OR mid-pre-TTS LocalLLM
leaves zero leaked audio, zero stale Speak State events, and sub-1s Turn-1 latency
for an immediately reconnecting second client:

Profiles:
1. hands_free_16k_disconnect_mid_tts_reconnect:
   - 16 kHz wire, 0 ms RTT, 0% drop, -12 dB / 40 ms / RT60=400 ms synthetic RIR echo.
   - Client 1 streams probe_clip_24k.pcm, receives stt.final + tts.start + >=10 TTS frames
     (with echo coupling active), then abruptly disconnects mid-TTS.
   - Client 2 connects ~50 ms later to the exact same ws_server.py URL, receives
     pipeline.mode as its first frame, holds 360 ms of silence (asserting 0 leaked audio
     bytes/frames and 0 stale stt.final/tts.start/interrupted), then streams
     synth_pause_clip_24k.pcm (Lagos weather) and receives a clean sub-1s response with
     0 false acoustic barge-ins.
2. hands_free_3g_8k_disconnect_mid_pre_tts_llm_reconnect:
   - 8 kHz phone-width wire, simulated 3G uplink (90 +/- 30 ms jitter, 5% drop),
     -12 dB / 40 ms / RT60=400 ms synthetic RIR echo.
   - Client 1 streams probe_clip_24k.pcm, waits for stt.final (so LocalLLM is actively
     generating pre-TTS before tts.start / first audio), then abruptly disconnects.
   - Client 2 connects ~50 ms later to the exact same ws_server.py URL, receives
     pipeline.mode as its first frame, holds 360 ms of silence (asserting 0 leaked audio
     bytes/frames and 0 stale stt.final/tts.start/interrupted from Client 1's cancelled
     LocalLLM), then streams synth_pause_clip_24k.pcm under 3G impairment + echo coupling
     and receives a clean sub-1s response with 0 false acoustic barge-ins.

Honest scope note: loopback 127.0.0.1 WebSocket with real local CPU models and
client-side simulated 3G RTT/jitter/loss and synthetic RIR echo coupling; not a real
room, speaker, microphone, or cellular WAN link.
"""

from __future__ import annotations

import asyncio
import collections
import datetime
import json
import math
import os
import random
import socket
import sys
import time
from collections.abc import Mapping
from pathlib import Path
from typing import Any, Callable

import numpy as np
import websockets

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "server" / "pipecat"))
sys.path.insert(0, str(ROOT / "server" / "whisper_loop"))

import loop as wl  # noqa: E402
from pipecat.pipeline.runner import WorkerRunner  # noqa: E402
from ws_server import build_ws_worker, resample_pcm16_mono  # noqa: E402


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _find_processor(pipeline: Any, cls_name: str) -> Any | None:
    procs = getattr(pipeline, "_processors", None) or getattr(pipeline, "processors", [])
    for p in procs:
        if type(p).__name__ == cls_name:
            return p
    return None


def _has_control_chars(val: str) -> bool:
    return any(ord(ch) < 32 or ord(ch) == 127 for ch in val)


def _validate_pos_int(name: str, val: int) -> int:
    if isinstance(val, bool) or not isinstance(val, int) or val <= 0 or val > sys.maxsize:
        raise ValueError(f"{name} must be a positive int <= sys.maxsize, got {val!r}")
    return val


def _validate_finite(
    name: str,
    val: float,
    *,
    min_val: float | None = None,
    max_val: float | None = None,
    strict_min: bool = False,
) -> float:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise ValueError(f"{name} must be a finite number, got {val!r}")
    try:
        fval = float(val)
    except OverflowError as exc:
        raise ValueError(f"{name} must be a finite number, got {val!r}") from exc
    if not math.isfinite(fval):
        raise ValueError(f"{name} must be a finite number, got {val!r}")
    if min_val is not None and (fval <= min_val if strict_min else fval < min_val):
        op = ">" if strict_min else ">="
        raise ValueError(f"{name} must be {op} {min_val}, got {val!r}")
    if max_val is not None and fval > max_val:
        raise ValueError(f"{name} must be <= {max_val}, got {val!r}")
    return fval


class _StreamingEchoPath:
    """Streaming synthetic speaker-to-mic room impulse response (delay + RT60 tail)."""

    def __init__(self, sr: int, echo_db: float, delay_ms: float, rt60_ms: float, seed: int) -> None:
        sr = _validate_pos_int("sr", sr)
        echo_db = _validate_finite("echo_db", echo_db)
        delay_ms = _validate_finite("delay_ms", delay_ms, min_val=0.0)
        rt60_ms = _validate_finite("rt60_ms", rt60_ms, min_val=0.0)
        if isinstance(seed, bool) or not isinstance(seed, int) or seed < 0:
            raise ValueError(f"seed must be a non-negative int, got {seed!r}")
        self.sr = sr
        try:
            delay_f = sr * delay_ms / 1000.0
            gain = 10.0 ** (echo_db / 20.0)
            tail_f = sr * min(rt60_ms, 600.0) / 1000.0
        except OverflowError as exc:
            raise ValueError("echo path parameters overflow finite bounds") from exc
        if not (math.isfinite(delay_f) and math.isfinite(gain) and math.isfinite(tail_f)):
            raise ValueError("echo path parameters overflow finite bounds")
        delay_samp = max(0, int(round(delay_f)))
        if rt60_ms > 0.0:
            tail_len = max(1, int(round(tail_f)))
            rng = np.random.default_rng(seed)
            t = np.arange(tail_len, dtype=np.float32) / float(sr)
            decay = np.exp(-6.907755 * t / (rt60_ms / 1000.0)).astype(np.float32)
            ir = rng.standard_normal(tail_len).astype(np.float32) * decay
            ir[0] = 1.0
            ir /= float(np.sqrt(np.sum(ir * ir)) + 1e-12)
            self.h = np.concatenate(
                [np.zeros(delay_samp, dtype=np.float32), ir * gain]
            ).astype(np.float32)
        else:
            self.h = np.zeros(delay_samp + 1, dtype=np.float32)
            self.h[delay_samp] = gain
        self._buf = np.zeros(len(self.h) - 1, dtype=np.float32)

    def process(self, spk_f32: np.ndarray) -> np.ndarray:
        arr = np.asarray(spk_f32, dtype=np.float32)
        if len(arr) == 0:
            return np.zeros(0, dtype=np.float32)
        if not np.all(np.isfinite(arr)):
            raise ValueError("spk_f32 must contain only finite samples")
        if len(self.h) == 1:
            return (arr * self.h[0]).astype(np.float32)
        spk_f32 = arr
        full = np.concatenate([self._buf, spk_f32])
        out = np.convolve(full, self.h, mode="valid").astype(np.float32)
        self._buf = full[-(len(self.h) - 1) :].copy()
        return out


class _PacedSender:
    """Real-time 20 ms chunk pacer with optional 3G propagation offset, jitter, and drop."""

    def __init__(
        self,
        ws: Any,
        one_way_ms: float,
        jitter_ms: float,
        loss_pct: float,
        rng: random.Random,
        mix_fn: Callable[[bytes], bytes],
    ) -> None:
        self.ws = ws
        self.one_way_ms = _validate_finite("one_way_ms", one_way_ms, min_val=0.0)
        self.jitter_ms = _validate_finite("jitter_ms", jitter_ms, min_val=0.0)
        self.loss_pct = _validate_finite("loss_pct", loss_pct, min_val=0.0, max_val=100.0)
        self.rng = rng
        self.mix_fn = mix_fn
        self.t0 = time.perf_counter()
        self.idx = 0
        self.dropped = 0
        self._first_sent = False

    async def send(self, raw_chunk: bytes) -> bool:
        target = self.t0 + self.idx * 0.020
        self.idx += 1
        if self.jitter_ms > 0.0:
            target += self.rng.uniform(-self.jitter_ms, self.jitter_ms) / 1000.0
        dt = target - time.perf_counter()
        if dt > 0.0:
            await asyncio.sleep(dt)
        # Advance local speaker playback and room echo before simulated uplink packet drop
        mixed_chunk = self.mix_fn(raw_chunk)
        if self.loss_pct > 0.0 and self.rng.random() < (self.loss_pct / 100.0):
            self.dropped += 1
            return True
        if self.one_way_ms > 0.0 and not self._first_sent:
            self._first_sent = True
            await asyncio.sleep(self.one_way_ms / 1000.0)
        try:
            await self.ws.send(mixed_chunk)
            return True
        except websockets.exceptions.ConnectionClosed:
            return False


async def _run_profile(
    *,
    name: str,
    disconnect_phase: str,  # "mid_tts" | "mid_pre_tts_llm"
    clip1_24k: bytes,
    clip2_24k: bytes,
    wire_sr: int,
    one_way_ms: float,
    jitter_ms: float,
    loss_pct: float,
    echo_db: float,
    echo_delay_ms: float,
    rt60_ms: float,
    seed: int,
) -> dict[str, Any]:
    if not isinstance(name, str) or not name.strip() or _has_control_chars(name):
        raise ValueError(f"name must be a non-empty string without control chars, got {name!r}")
    if isinstance(seed, bool) or not isinstance(seed, int) or seed < 0:
        raise ValueError(f"seed must be a non-negative int, got {seed!r}")
    if disconnect_phase not in ("mid_tts", "mid_pre_tts_llm"):
        raise ValueError(f"disconnect_phase must be 'mid_tts' or 'mid_pre_tts_llm', got {disconnect_phase!r}")
    norm_clips: list[bytes] = []
    for cname, cbytes in (("clip1_24k", clip1_24k), ("clip2_24k", clip2_24k)):
        if not isinstance(cbytes, (bytes, bytearray, memoryview)):
            raise ValueError(f"{cname} must be non-empty even-length PCM16 bytes")
        try:
            raw_b = memoryview(cbytes).cast("B").tobytes()
        except (BufferError, TypeError, ValueError) as exc:
            raise ValueError(f"{cname} must be non-empty even-length PCM16 bytes") from exc
        if len(raw_b) == 0 or len(raw_b) % 2 != 0:
            raise ValueError(f"{cname} must be non-empty even-length PCM16 bytes")
        norm_clips.append(raw_b)
    clip1_24k, clip2_24k = norm_clips
    wire_sr = _validate_pos_int("wire_sr", wire_sr)
    one_way_ms = _validate_finite("one_way_ms", one_way_ms, min_val=0.0)
    jitter_ms = _validate_finite("jitter_ms", jitter_ms, min_val=0.0)
    loss_pct = _validate_finite("loss_pct", loss_pct, min_val=0.0, max_val=100.0)
    echo_db = _validate_finite("echo_db", echo_db)
    echo_delay_ms = _validate_finite("echo_delay_ms", echo_delay_ms, min_val=0.0)
    rt60_ms = _validate_finite("rt60_ms", rt60_ms, min_val=0.0)
    port = _free_port()
    events: list[dict[str, Any]] = []

    def _emit(ev: Any) -> None:
        if isinstance(ev, Mapping):
            events.append(dict(ev))

    saved_env = os.environ.copy()
    try:
        transport, pipeline, worker = build_ws_worker(
            host="127.0.0.1",
            port=port,
            emit=_emit,
            mode="pipecat",
            use_real_local=True,
            hands_free=True,
            audio_in_sample_rate=wire_sr,
            audio_out_sample_rate=wire_sr,
        )
    finally:
        os.environ.clear()
        os.environ.update(saved_env)

    llm_proc = _find_processor(pipeline, "LocalLLM")
    tts_proc = _find_processor(pipeline, "PiperTTS")
    ab_proc = _find_processor(pipeline, "AcousticBargeIn")

    ready = asyncio.Event()

    @transport.event_handler("on_websocket_ready")
    async def _on_ready(_transport):
        ready.set()

    runner = WorkerRunner(handle_sigint=False)
    await runner.add_workers(worker)
    server_task = asyncio.create_task(runner.run())

    try:
        chunk_samples_f = wire_sr * 0.020
    except OverflowError as exc:
        raise ValueError(f"wire_sr={wire_sr!r} overflows chunk size") from exc
    if not math.isfinite(chunk_samples_f) or int(chunk_samples_f) <= 0:
        raise ValueError(f"wire_sr={wire_sr!r} yields invalid 20 ms chunk size")
    clip1_wire = resample_pcm16_mono(clip1_24k, 24000, wire_sr)
    clip2_wire = resample_pcm16_mono(clip2_24k, 24000, wire_sr)
    chunk_bytes = int(chunk_samples_f) * 2
    zero_chunk = bytes(chunk_bytes)
    rng = random.Random(seed)
    ws_url = f"ws://127.0.0.1:{port}"

    c1_stt_final_t: float | None = None
    c1_first_audio_t: float | None = None
    c1_disconnect_t: float | None = None
    c1_audio_frames = 0
    c1_audio_bytes = 0
    c1_tts_start_count = 0
    c1_stt_texts: list[str] = []
    c1_chunks_dropped = 0
    c1_echo_chunks_mixed = 0

    c2_connected_t: float | None = None
    c2_first_msg_type: str | None = None
    c2_first_msg_was_pipeline_mode = False
    c2_pre_speech_leaked_audio_frames = 0
    c2_pre_speech_leaked_audio_bytes = 0
    c2_pre_speech_stale_events: list[str] = []

    c2_stt_final_t: float | None = None
    c2_first_audio_t: float | None = None
    c2_last_audio_t: float | None = None
    c2_audio_frames = 0
    c2_audio_bytes = 0
    c2_tts_start_count = 0
    c2_tts_end_count = 0
    c2_interrupted_msgs = 0
    c2_stt_texts: list[str] = []
    c2_chunks_dropped = 0
    c2_echo_chunks_mixed = 0

    try:
        await asyncio.wait_for(ready.wait(), timeout=20.0)

        # ---- CLIENT 1: connect, trigger turn, abruptly disconnect mid-TTS or mid-pre-TTS LLM ----
        c1_trigger_disconnect = asyncio.Event()
        c1_echo_pending: collections.deque[float] = collections.deque()
        c1_echo_path = _StreamingEchoPath(wire_sr, echo_db, echo_delay_ms, rt60_ms, seed=seed)

        def _mix_c1_echo(chunk_pcm: bytes) -> bytes:
            nonlocal c1_echo_chunks_mixed
            near = np.frombuffer(chunk_pcm, dtype=np.int16).astype(np.float32)
            n = len(near)
            spk = np.zeros(n, dtype=np.float32)
            avail = min(n, len(c1_echo_pending))
            if avail > 0:
                for i in range(avail):
                    spk[i] = c1_echo_pending.popleft()
                c1_echo_chunks_mixed += 1
            echo = c1_echo_path.process(spk)
            mixed = np.clip(np.rint(near + echo), -32768.0, 32767.0).astype(np.int16)
            return mixed.tobytes()

        async with websockets.connect(ws_url, max_size=None) as ws1:
            pacer1 = _PacedSender(ws1, one_way_ms, jitter_ms, loss_pct, rng, _mix_c1_echo)

            async def _c1_recv() -> None:
                nonlocal c1_stt_final_t, c1_first_audio_t, c1_audio_frames, c1_audio_bytes, c1_tts_start_count
                try:
                    async for raw in ws1:
                        now = time.perf_counter()
                        if isinstance(raw, (bytes, bytearray, memoryview)):
                            try:
                                raw_b = memoryview(raw).cast("B")
                            except (BufferError, TypeError, ValueError):
                                continue
                            if c1_first_audio_t is None:
                                c1_first_audio_t = now
                            c1_audio_frames += 1
                            c1_audio_bytes += len(raw_b)
                            even = raw_b[: len(raw_b) - (len(raw_b) % 2)]
                            s = np.frombuffer(even, dtype=np.int16).astype(np.float32)
                            c1_echo_pending.extend(s.tolist())
                            if disconnect_phase == "mid_tts" and c1_audio_frames >= 10:
                                c1_trigger_disconnect.set()
                                return
                        else:
                            try:
                                msg = json.loads(raw)
                            except (json.JSONDecodeError, TypeError):
                                continue
                            if not isinstance(msg, Mapping):
                                continue
                            mtype = msg.get("type")
                            if mtype == "stt.final":
                                if c1_stt_final_t is None:
                                    c1_stt_final_t = now
                                c1_stt_texts.append(str(msg.get("text", "")))
                                if disconnect_phase == "mid_pre_tts_llm":
                                    await asyncio.sleep(0.040)
                                    c1_trigger_disconnect.set()
                                    return
                            elif mtype == "tts.start":
                                c1_tts_start_count += 1
                except websockets.ConnectionClosed:
                    pass
                finally:
                    c1_trigger_disconnect.set()

            async def _c1_send() -> None:
                try:
                    for _ in range(8):
                        if c1_trigger_disconnect.is_set():
                            return
                        if not await pacer1.send(zero_chunk):
                            return
                    for off in range(0, len(clip1_wire), chunk_bytes):
                        if c1_trigger_disconnect.is_set():
                            return
                        chunk = clip1_wire[off : off + chunk_bytes]
                        if len(chunk) < chunk_bytes:
                            chunk = chunk + bytes(chunk_bytes - len(chunk))
                        if not await pacer1.send(chunk):
                            return
                    deadline = time.perf_counter() + 15.0
                    while not c1_trigger_disconnect.is_set() and time.perf_counter() < deadline:
                        if not await pacer1.send(zero_chunk):
                            return
                except BaseException:
                    c1_trigger_disconnect.set()
                    raise

            r1 = asyncio.create_task(_c1_recv())
            s1 = asyncio.create_task(_c1_send())
            try:
                await asyncio.wait_for(c1_trigger_disconnect.wait(), timeout=20.0)
                c1_disconnect_t = time.perf_counter()
                c1_chunks_dropped = pacer1.dropped
                for t in (r1, s1):
                    if t.done() and not t.cancelled() and t.exception() is not None:
                        raise t.exception()
            finally:
                for t in (s1, r1):
                    if not t.done():
                        t.cancel()
                await asyncio.gather(s1, r1, return_exceptions=True)

        # ---- Brief 50 ms gap, then CLIENT 2 immediately reconnects to the SAME ws_server ----
        await asyncio.sleep(0.050)

        c2_echo_pending: collections.deque[float] = collections.deque()
        c2_echo_path = _StreamingEchoPath(wire_sr, echo_db, echo_delay_ms, rt60_ms, seed=seed + 1000)
        c2_speech_started = False
        c2_stream_done = asyncio.Event()
        c2_recv_done = asyncio.Event()

        def _mix_c2_echo(chunk_pcm: bytes) -> bytes:
            nonlocal c2_echo_chunks_mixed
            near = np.frombuffer(chunk_pcm, dtype=np.int16).astype(np.float32)
            n = len(near)
            spk = np.zeros(n, dtype=np.float32)
            avail = min(n, len(c2_echo_pending))
            if avail > 0:
                for i in range(avail):
                    spk[i] = c2_echo_pending.popleft()
                c2_echo_chunks_mixed += 1
            echo = c2_echo_path.process(spk)
            mixed = np.clip(np.rint(near + echo), -32768.0, 32767.0).astype(np.int16)
            return mixed.tobytes()

        async with websockets.connect(ws_url, max_size=None) as ws2:
            c2_connected_t = time.perf_counter()
            pacer2 = _PacedSender(ws2, one_way_ms, jitter_ms, loss_pct, rng, _mix_c2_echo)

            async def _c2_recv() -> None:
                nonlocal c2_first_msg_type, c2_first_msg_was_pipeline_mode
                nonlocal c2_pre_speech_leaked_audio_frames, c2_pre_speech_leaked_audio_bytes
                nonlocal c2_stt_final_t, c2_first_audio_t, c2_last_audio_t
                nonlocal c2_audio_frames, c2_audio_bytes, c2_tts_start_count, c2_tts_end_count
                nonlocal c2_interrupted_msgs
                try:
                    while True:
                        timeout = 1.8 if (c2_stream_done.is_set() and c2_tts_end_count > 0) else 15.0
                        try:
                            raw = await asyncio.wait_for(ws2.recv(), timeout=timeout)
                        except asyncio.TimeoutError:
                            if c2_stream_done.is_set():
                                break
                            continue
                        now = time.perf_counter()
                        if isinstance(raw, (bytes, bytearray, memoryview)):
                            try:
                                raw_b = memoryview(raw).cast("B")
                            except (BufferError, TypeError, ValueError):
                                continue
                            if c2_first_msg_type is None:
                                c2_first_msg_type = "binary_audio"
                            if not c2_speech_started:
                                c2_pre_speech_leaked_audio_frames += 1
                                c2_pre_speech_leaked_audio_bytes += len(raw_b)
                            else:
                                if c2_first_audio_t is None and c2_stt_final_t is not None:
                                    c2_first_audio_t = now
                                c2_last_audio_t = now
                                c2_audio_frames += 1
                                c2_audio_bytes += len(raw_b)
                                even = raw_b[: len(raw_b) - (len(raw_b) % 2)]
                                s = np.frombuffer(even, dtype=np.int16).astype(np.float32)
                                c2_echo_pending.extend(s.tolist())
                        else:
                            try:
                                msg = json.loads(raw)
                            except (json.JSONDecodeError, TypeError):
                                continue
                            if not isinstance(msg, Mapping):
                                continue
                            mtype = str(msg.get("type", ""))
                            if c2_first_msg_type is None:
                                c2_first_msg_type = mtype
                                c2_first_msg_was_pipeline_mode = (
                                    mtype == "pipeline.mode" and msg.get("mode") == "pipecat"
                                )
                            if not c2_speech_started:
                                if mtype != "pipeline.mode":
                                    c2_pre_speech_stale_events.append(mtype)
                            else:
                                if mtype == "stt.final":
                                    if c2_stt_final_t is None:
                                        c2_stt_final_t = now
                                    c2_stt_texts.append(str(msg.get("text", "")))
                                elif mtype == "tts.start":
                                    c2_tts_start_count += 1
                                elif mtype == "tts.end":
                                    c2_tts_end_count += 1
                                elif mtype == "interrupted":
                                    c2_interrupted_msgs += 1
                except websockets.ConnectionClosed:
                    pass
                finally:
                    c2_recv_done.set()

            async def _c2_send() -> None:
                nonlocal c2_speech_started
                # 1. Hold 360 ms of silence (18 x 20 ms) BEFORE speaking to catch any leaked
                #    Client-1 audio or stale Speak State events.
                for _ in range(18):
                    if c2_recv_done.is_set():
                        return
                    if not await pacer2.send(zero_chunk):
                        return

                # 2. Stream Client 2's speech (Lagos weather clip) + trailing silence with echo.
                c2_speech_started = True
                for off in range(0, len(clip2_wire), chunk_bytes):
                    if c2_recv_done.is_set():
                        return
                    chunk = clip2_wire[off : off + chunk_bytes]
                    if len(chunk) < chunk_bytes:
                        chunk = chunk + bytes(chunk_bytes - len(chunk))
                    if not await pacer2.send(chunk):
                        return
                c2_stream_done.set()
                deadline = time.perf_counter() + 20.0
                while not c2_recv_done.is_set() and time.perf_counter() < deadline:
                    if not await pacer2.send(zero_chunk):
                        return

            r2 = asyncio.create_task(_c2_recv())
            s2 = asyncio.create_task(_c2_send())
            try:
                await asyncio.wait_for(r2, timeout=30.0)
                c2_chunks_dropped = pacer2.dropped
                if s2.done() and not s2.cancelled() and s2.exception() is not None:
                    raise s2.exception()
            finally:
                for t in (s2, r2):
                    if not t.done():
                        t.cancel()
                await asyncio.gather(s2, r2, return_exceptions=True)

    finally:
        try:
            await runner.cancel()
            await asyncio.wait_for(server_task, timeout=5.0)
        except BaseException:
            if not server_task.done():
                server_task.cancel()
                await asyncio.gather(server_task, return_exceptions=True)

    reconnect_gap_ms = (
        round(max(0.0, (c2_connected_t - c1_disconnect_t) * 1000.0), 2)
        if c2_connected_t is not None and c1_disconnect_t is not None
        else None
    )
    c1_stt_to_audio_ms = (
        round(max(0.0, (c1_first_audio_t - c1_stt_final_t) * 1000.0), 2)
        if c1_first_audio_t is not None and c1_stt_final_t is not None
        else None
    )
    c2_stt_to_audio_ms = (
        round(max(0.0, (c2_first_audio_t - c2_stt_final_t) * 1000.0), 2)
        if c2_first_audio_t is not None and c2_stt_final_t is not None
        else None
    )

    llm_cancelled = int(getattr(llm_proc, "cancelled", 0)) if llm_proc is not None else 0
    llm_vad_cancelled = int(getattr(llm_proc, "vad_cancelled", 0)) if llm_proc is not None else 0
    tts_stale_dropped = int(getattr(tts_proc, "stale_dropped", 0)) if tts_proc is not None else 0
    ab_triggers = int(getattr(ab_proc, "bargeins", 0)) if ab_proc is not None else 0
    ab_fast_dt = int(getattr(ab_proc, "fast_dt_bargeins", 0)) if ab_proc is not None else 0

    event_types: dict[str, int] = collections.Counter(str(e.get("type", "")) for e in events)

    passed = (
        c1_stt_final_t is not None
        and (c1_audio_frames >= 10 if disconnect_phase == "mid_tts" else c1_tts_start_count == 0)
        and c2_first_msg_was_pipeline_mode
        and c2_pre_speech_leaked_audio_frames == 0
        and c2_pre_speech_leaked_audio_bytes == 0
        and len(c2_pre_speech_stale_events) == 0
        and len(c2_stt_texts) == 1
        and c2_stt_to_audio_ms is not None
        and c2_stt_to_audio_ms < 1000.0
        and c2_audio_frames > 0
        and c2_tts_start_count >= 1
        and c2_tts_end_count >= 1
        and c2_interrupted_msgs == 0
        and ab_triggers == 0
    )

    return {
        "profile": name,
        "disconnect_phase": disconnect_phase,
        "wire_sample_rate": wire_sr,
        "uplink_impairment": {
            "one_way_ms": one_way_ms,
            "jitter_ms": jitter_ms,
            "loss_pct": loss_pct,
            "c1_chunks_dropped": c1_chunks_dropped,
            "c2_chunks_dropped": c2_chunks_dropped,
        },
        "echo_coupling": {
            "echo_db": echo_db,
            "echo_delay_ms": echo_delay_ms,
            "rt60_ms": rt60_ms,
            "c1_echo_chunks_mixed": c1_echo_chunks_mixed,
            "c2_echo_chunks_mixed": c2_echo_chunks_mixed,
        },
        "reconnect_gap_ms": reconnect_gap_ms,
        "client1_aborted": {
            "stt_final_texts": c1_stt_texts,
            "stt_final_to_first_ws_audio_ms": c1_stt_to_audio_ms,
            "audio_frames_before_disconnect": c1_audio_frames,
            "audio_bytes_before_disconnect": c1_audio_bytes,
            "tts_start_count": c1_tts_start_count,
        },
        "client2_reconnected": {
            "first_msg_type": c2_first_msg_type,
            "first_msg_was_pipeline_mode": c2_first_msg_was_pipeline_mode,
            "pre_speech_leaked_audio_frames": c2_pre_speech_leaked_audio_frames,
            "pre_speech_leaked_audio_bytes": c2_pre_speech_leaked_audio_bytes,
            "pre_speech_stale_events": c2_pre_speech_stale_events,
            "stt_final_texts": c2_stt_texts,
            "stt_final_to_first_ws_audio_ms": c2_stt_to_audio_ms,
            "audio_frames_on_wire": c2_audio_frames,
            "audio_bytes_on_wire": c2_audio_bytes,
            "audio_secs_on_wire": round(c2_audio_bytes / (wire_sr * 2), 2),
            "tts_start_count": c2_tts_start_count,
            "tts_end_count": c2_tts_end_count,
            "interrupted_ws_msgs": c2_interrupted_msgs,
        },
        "server_counters": {
            "llm_cancelled": llm_cancelled,
            "llm_vad_cancelled": llm_vad_cancelled,
            "tts_stale_dropped": tts_stale_dropped,
            "acoustic_bargein_triggers": ab_triggers,
            "acoustic_bargein_fast_dt": ab_fast_dt,
            "speak_state_event_counts": dict(event_types),
        },
        "passed": passed,
    }


def main() -> int:
    clip1 = ROOT / "fixtures" / "audio" / "probe_clip_24k.pcm"
    clip2 = ROOT / "fixtures" / "audio" / "synth_pause_clip_24k.pcm"
    if not clip1.is_file() or not clip2.is_file():
        print(f"Missing fixtures: {clip1} / {clip2}", file=sys.stderr)
        return 2

    os.environ.setdefault("VS_WHISPER_LOOP_PROFILE", "fast")
    os.environ.setdefault("VS_VAD", "silero")
    os.environ.setdefault("VS_WHISPER_STT", "faster")
    os.environ.setdefault("VS_WHISPER_LLM", "llama")
    os.environ.setdefault("VS_WHISPER_TTS", "piper")
    preload = wl.preload_models(parallel=True, warmup=True)

    raw1 = clip1.read_bytes()
    raw2 = clip2.read_bytes()
    clip1_bytes = raw1[0 : int(24000 * 2.15) * 2]
    clip2_bytes = raw2[int(24000 * 0.32) * 2 : int(24000 * 2.40) * 2]

    async def _all() -> list[dict[str, Any]]:
        r1 = await _run_profile(
            name="hands_free_16k_disconnect_mid_tts_reconnect",
            disconnect_phase="mid_tts",
            clip1_24k=clip1_bytes,
            clip2_24k=clip2_bytes,
            wire_sr=16000,
            one_way_ms=0.0,
            jitter_ms=0.0,
            loss_pct=0.0,
            echo_db=-12.0,
            echo_delay_ms=40.0,
            rt60_ms=400.0,
            seed=1910,
        )
        r2 = await _run_profile(
            name="hands_free_3g_8k_disconnect_mid_pre_tts_llm_reconnect",
            disconnect_phase="mid_pre_tts_llm",
            clip1_24k=clip1_bytes,
            clip2_24k=clip2_bytes,
            wire_sr=8000,
            one_way_ms=90.0,
            jitter_ms=30.0,
            loss_pct=5.0,
            echo_db=-12.0,
            echo_delay_ms=40.0,
            rt60_ms=400.0,
            seed=1911,
        )
        return [r1, r2]

    raw_results = asyncio.run(_all())
    results = [dict(r) if isinstance(r, Mapping) else r for r in raw_results]
    all_passed = bool(results) and all(isinstance(r, Mapping) and r.get("passed") is True for r in results)
    summary = {
        "timestamp_utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "preload": preload,
        "honest_scope": (
            "Loopback 127.0.0.1 WebSocket with real local CPU models (Silero VAD, "
            "faster-whisper tiny.en, llama.cpp Qwen2.5-0.5B, Piper en_US-lessac-low) "
            "and client-side simulated 3G RTT/jitter/loss and synthetic RIR echo coupling; "
            "not a real room, speaker, microphone, or cellular WAN link."
        ),
        "profiles": results,
        "all_passed": all_passed,
    }

    out_path = ROOT / "probe-results" / "pipecat_ws_reconnect_probe.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(summary, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(json.dumps(summary, indent=2, allow_nan=False))
    return 0 if summary["all_passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())

