"""Real-audio loopback WebSocket probe for runtime mid-session pipeline.mode switching.

Verifies end-to-end on a live ws_server.py instance starting in mode="pipecat" with
use_real_local=True and hands_free=True (HANDS_FREE_ECHO_DEFAULTS: MDF EchoCancelIn,
VS_VAD_STOP_SECS=0.3, BotSpeechMonitor, AcousticBargeIn, SpeakStateBridge, real local CPU
Silero VAD + faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper en_US-lessac-low):

  1. Initial WS JSON announcement is {"type": "pipeline.mode", "mode": "pipecat"}.
  2. Turn 1 real speech streams through the hands-free pipeline -> sub-1s Turn-1 TTS on wire.
  3. Mid-Turn-1 TTS (>= 300 ms audio received), client sends
     {"type": "pipeline.mode", "mode": "whisper_loop"}:
       - Server immediately cuts Turn-1 TTS with {"type": "interrupted", "source": "mode_switch"}
       - Followed by {"type": "pipeline.mode", "mode": "whisper_loop"}
       - 0 post-interrupted Turn-1 audio frames leak onto the wire.
  4. Redundant same-mode {"type": "pipeline.mode", "mode": "whisper_loop"} is a clean no-op.
  5. Turn 2 real speech ("What is the weather like in Lagos?") in whisper_loop mode streams
     full TTS audio over WS with sub-1s stt_final -> first_ws_audio latency and 0 post-Turn-2
     false acoustic barge-ins under -12 dB / 40 ms / RT60=400 ms RIR echo coupling.
  6. Client switches back {"type": "pipeline.mode", "mode": "pipecat"}, disconnects, and
     a reconnecting Client 2 immediately receives {"type": "pipeline.mode", "mode": "pipecat"}
     as its first message with 0 stale bytes.

Runs three profiles:
  - mode_switch_hf_16k_reverb: 16 kHz wideband wire, 0 ms RTT, 0% drop, -12 dB / 40 ms / RT60=400 ms (mid-TTS switch)
  - mode_switch_hf_3g_8k_reverb: 8 kHz phone-width wire, simulated 3G uplink
    90 +/- 30 ms jitter, 5% drop, -12 dB / 40 ms / RT60=400 ms (mid-TTS switch)
  - mode_switch_hf_3g_8k_reverb_mid_pre_tts_llm: 8 kHz phone-width wire, simulated 3G uplink
    90 +/- 30 ms jitter, 5% drop, -12 dB / 40 ms / RT60=400 ms (mid-pre-TTS-LLM switch right
    after Turn-1 stt.final, verifying LocalLLM cancellation and 0B Turn-1 wire audio leak)

Scope honesty: loopback 127.0.0.1 WebSocket with real local CPU models; 3G network
RTT/jitter/loss and reverberant room echo coupling are deterministically simulated
client-side (not a real room, speaker, microphone, or cellular WAN link).
"""

from __future__ import annotations

import asyncio
import collections
import json
import math
import os
import random
import socket
import sys
import time
from collections.abc import Mapping
from pathlib import Path

import numpy as np
import websockets

ROOT = Path(__file__).resolve().parents[3]
SERVER = ROOT / "server"
for p in (SERVER / "pipecat", SERVER / "whisper_loop", SERVER / "speak_state"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from pipecat.frames.frames import EndFrame  # noqa: E402
from pipecat.pipeline.runner import WorkerRunner  # noqa: E402

import loop as wl  # noqa: E402
from ws_server import RESAMPLER_BACKEND, build_ws_worker, resample_pcm16_mono  # noqa: E402


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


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


def _load_slice_at_sr(path: Path, target_sr: int, start_secs: float, end_secs: float) -> bytes:
    target_sr = _validate_pos_int("target_sr", target_sr)
    start_secs = _validate_finite("start_secs", start_secs, min_val=0.0)
    end_secs = _validate_finite("end_secs", end_secs, min_val=start_secs, strict_min=True)
    raw = path.read_bytes()
    if len(raw) % 2:
        raw = raw[:-1]
    src_sr = 24000
    s0 = start_secs * src_sr
    s1 = end_secs * src_sr
    if not (math.isfinite(s0) and math.isfinite(s1)):
        raise ValueError(f"slice [{start_secs}, {end_secs}]s overflows sample count")
    b0 = int(s0) * 2
    b1 = int(s1) * 2
    sl = raw[b0:b1]
    if len(sl) % 2:
        sl = sl[:-1]
    if not sl:
        raise ValueError(f"PCM16 slice [{start_secs}, {end_secs}]s is empty: {path}")
    return resample_pcm16_mono(sl, src_sr, target_sr) if target_sr != src_sr else sl


def _silence(sr: int, secs: float) -> bytes:
    sr = _validate_pos_int("sr", sr)
    secs = _validate_finite("secs", secs, min_val=0.0)
    try:
        nsamp = sr * secs
    except OverflowError as exc:
        raise ValueError(f"sr={sr!r}, secs={secs!r} overflows silence length") from exc
    if not math.isfinite(nsamp):
        raise ValueError(f"sr={sr!r}, secs={secs!r} overflows silence length")
    return bytes(int(nsamp) * 2)


def _find_processor(pipeline, cls_name: str):
    for p in getattr(pipeline, "_processors", []):
        if type(p).__name__ == cls_name:
            return p
    return None


class _StreamingEchoPath:
    """Deterministic streaming reverberant room echo simulator (delay + exponential RIR)."""

    def __init__(self, sr: int, echo_db: float, delay_ms: float, rt60_ms: float, seed: int = 195):
        sr = _validate_pos_int("sr", sr)
        echo_db = _validate_finite("echo_db", echo_db)
        delay_ms = _validate_finite("delay_ms", delay_ms, min_val=0.0)
        rt60_ms = _validate_finite("rt60_ms", rt60_ms, min_val=0.0)
        if isinstance(seed, bool) or not isinstance(seed, int) or seed < 0:
            raise ValueError(f"seed must be a non-negative int, got {seed!r}")
        self.sr = sr
        try:
            self.gain = 10.0 ** (echo_db / 20.0)
            delay_f = sr * delay_ms / 1000.0
            rir_f = sr * (rt60_ms / 1000.0)
        except OverflowError as exc:
            raise ValueError("echo path parameters overflow finite bounds") from exc
        if not (math.isfinite(self.gain) and math.isfinite(delay_f) and math.isfinite(rir_f)):
            raise ValueError("echo path parameters overflow finite bounds")
        self.delay_samples = max(0, int(round(delay_f)))
        self._delay_buf: collections.deque[float] = collections.deque(
            [0.0] * self.delay_samples, maxlen=max(1, self.delay_samples)
        )
        if rt60_ms > 0.0:
            n_rir = max(1, int(round(rir_f)))
            rng = np.random.default_rng(seed)
            t = np.arange(n_rir, dtype=np.float32) / float(sr)
            decay = np.exp(-6.907755 * t / (rt60_ms / 1000.0))
            rir = rng.standard_normal(n_rir).astype(np.float32) * decay
            rir[0] = 1.0
            norm = float(np.sqrt(np.sum(rir * rir)))
            self.rir = (rir / norm).astype(np.float32) if norm > 0 else np.array([1.0], dtype=np.float32)
        else:
            self.rir = np.array([1.0], dtype=np.float32)
        self._hist = np.zeros(max(0, len(self.rir) - 1), dtype=np.float32)

    def process(self, speaker_chunk: np.ndarray) -> np.ndarray:
        arr = np.asarray(speaker_chunk, dtype=np.float32)
        if len(arr) == 0:
            return np.zeros(0, dtype=np.float32)
        if not np.all(np.isfinite(arr)):
            raise ValueError("speaker_chunk must contain only finite samples")
        speaker_chunk = arr
        delayed = np.empty(len(speaker_chunk), dtype=np.float32)
        if self.delay_samples > 0:
            for i, s in enumerate(speaker_chunk):
                self._delay_buf.append(float(s))
                delayed[i] = self._delay_buf.popleft()
        else:
            delayed[:] = speaker_chunk

        if len(self.rir) == 1:
            return delayed * (self.gain * float(self.rir[0]))

        x = np.concatenate([self._hist, delayed])
        y = np.convolve(x, self.rir, mode="valid")
        self._hist = x[-(len(self.rir) - 1) :].copy()
        return (y * self.gain).astype(np.float32)


async def run_mode_switch_profile(
    name: str,
    clip1_path: Path,
    clip2_path: Path,
    wire_sr: int,
    one_way_ms: float,
    jitter_ms: float,
    loss_pct: float,
    switch_after_ms: float = 300.0,
    switch_trigger: str = "tts",
    seed: int = 195,
    echo_db: float = -12.0,
    echo_delay_ms: float = 40.0,
    rt60_ms: float = 400.0,
) -> dict:
    if not isinstance(name, str) or not name.strip() or _has_control_chars(name):
        raise ValueError(f"name must be a non-empty string without control chars, got {name!r}")
    if isinstance(seed, bool) or not isinstance(seed, int) or seed < 0:
        raise ValueError(f"seed must be a non-negative int, got {seed!r}")
    if switch_trigger not in ("tts", "pre_tts_llm"):
        raise ValueError(f"switch_trigger must be 'tts' or 'pre_tts_llm', got {switch_trigger!r}")
    wire_sr = _validate_pos_int("wire_sr", wire_sr)
    one_way_ms = _validate_finite("one_way_ms", one_way_ms, min_val=0.0)
    jitter_ms = _validate_finite("jitter_ms", jitter_ms, min_val=0.0)
    loss_pct = _validate_finite("loss_pct", loss_pct, min_val=0.0, max_val=100.0)
    switch_after_ms = _validate_finite("switch_after_ms", switch_after_ms, min_val=0.0)
    echo_db = _validate_finite("echo_db", echo_db)
    echo_delay_ms = _validate_finite("echo_delay_ms", echo_delay_ms, min_val=0.0)
    rt60_ms = _validate_finite("rt60_ms", rt60_ms, min_val=0.0)
    try:
        chunk_samples_f = wire_sr * 0.020
        switch_trigger_f = wire_sr * 2 * (switch_after_ms / 1000.0)
    except OverflowError as exc:
        raise ValueError("wire_sr/switch_after_ms overflows byte count") from exc
    if not (math.isfinite(chunk_samples_f) and math.isfinite(switch_trigger_f)) or int(chunk_samples_f) <= 0:
        raise ValueError("wire_sr/switch_after_ms yields invalid byte count")
    chunk_samples = int(chunk_samples_f)
    chunk_bytes = chunk_samples * 2
    switch_trigger_bytes = int(switch_trigger_f)
    rng = random.Random(seed)
    t1_pcm = _load_slice_at_sr(clip1_path, wire_sr, start_secs=0.0, end_secs=2.15) + _silence(wire_sr, 1.0)
    t2_pcm = _load_slice_at_sr(clip2_path, wire_sr, start_secs=0.32, end_secs=2.40) + _silence(wire_sr, 1.0)
    port = _free_port()

    events: list[tuple[float, dict]] = []

    def _emit(ev: Mapping) -> None:
        if isinstance(ev, Mapping):
            events.append((time.perf_counter(), dict(ev)))

    transport, pipeline, worker = build_ws_worker(
        host="127.0.0.1",
        port=port,
        mode="pipecat",
        audio_in_sample_rate=wire_sr,
        audio_out_sample_rate=wire_sr,
        pipeline_sample_rate=16000,
        use_real_local=True,
        emit=_emit,
        forward_speak_events=True,
        hands_free=True,
    )

    ready = asyncio.Event()

    @transport.event_handler("on_websocket_ready")
    async def _on_ready(_t):
        ready.set()

    runner = WorkerRunner(handle_sigint=False)
    await runner.add_workers(worker)
    server_task = asyncio.create_task(runner.run())

    echo_path = _StreamingEchoPath(wire_sr, echo_db, echo_delay_ms, rt60_ms, seed=seed)
    speaker_q = bytearray()

    first_ws_json: dict | None = None
    ws_json_log: list[dict] = []
    t1_stt_final_t: float | None = None
    t1_first_audio_t: float | None = None
    t1_audio_bytes = 0
    t1_audio_frames = 0
    t1_tts_start_count = 0

    switch1_sent_t: float | None = None
    switch1_interrupted_t: float | None = None
    switch1_mode_t: float | None = None
    switch1_interrupted_msg: dict | None = None
    switch1_mode_msg: dict | None = None
    post_switch1_t1_frames = 0
    post_switch1_t1_bytes = 0

    t2_stt_final_t: float | None = None
    t2_first_audio_t: float | None = None
    t2_last_audio_t: float | None = None
    t2_audio_bytes = 0
    t2_audio_frames = 0
    post_t2_false_bargeins = 0

    switch2_sent_t: float | None = None
    switch2_interrupted_t: float | None = None
    switch2_mode_t: float | None = None
    reconnect_first_msg: dict | None = None
    reconnect_stale_audio_bytes = 0

    chunks_dropped = 0
    echo_chunks_mixed = 0

    switch1_ready = asyncio.Event()
    switch1_done = asyncio.Event()
    t2_send_done = asyncio.Event()
    t2_complete = asyncio.Event()
    switch2_done = asyncio.Event()
    recv_done = asyncio.Event()

    phase = "turn1"  # turn1 -> switching1 -> turn2 -> switching2 -> done

    def _mix_echo(chunk_pcm: bytes) -> bytes:
        nonlocal echo_chunks_mixed
        mic = np.frombuffer(chunk_pcm, dtype=np.int16).astype(np.float32)
        if len(speaker_q) >= chunk_bytes:
            spk_bytes = bytes(speaker_q[:chunk_bytes])
            del speaker_q[:chunk_bytes]
            spk = np.frombuffer(spk_bytes, dtype=np.int16).astype(np.float32)
            echo_chunks_mixed += 1
        elif len(speaker_q) > 0:
            rem = bytes(speaker_q)
            speaker_q.clear()
            spk_bytes = rem + bytes(chunk_bytes - len(rem))
            spk = np.frombuffer(spk_bytes, dtype=np.int16).astype(np.float32)
            echo_chunks_mixed += 1
        else:
            spk = np.zeros(chunk_samples, dtype=np.float32)
        echo = echo_path.process(spk)
        mixed = np.clip(np.rint(mic + echo), -32768, 32767).astype(np.int16)
        return mixed.tobytes()

    try:
        await asyncio.wait_for(ready.wait(), timeout=10.0)
        url = f"ws://127.0.0.1:{port}"
        async with websockets.connect(url, max_size=None) as ws:
            async def _sender():
                nonlocal chunks_dropped, switch1_sent_t, switch2_sent_t, phase
                t0 = time.perf_counter()
                idx = 0
                first_sent = False
                zero_chunk = bytes(chunk_bytes)

                async def _send_chunk(raw_chunk: bytes) -> bool:
                    nonlocal idx, first_sent, chunks_dropped
                    target = t0 + idx * 0.020
                    idx += 1
                    if jitter_ms > 0:
                        target += rng.uniform(-jitter_ms, jitter_ms) / 1000.0
                    dt = target - time.perf_counter()
                    if dt > 0:
                        await asyncio.sleep(dt)
                    # Advance local speaker echo before simulated uplink packet drop
                    mixed_chunk = _mix_echo(raw_chunk)
                    if loss_pct > 0.0 and rng.random() < (loss_pct / 100.0):
                        chunks_dropped += 1
                        return True
                    if one_way_ms > 0 and not first_sent:
                        first_sent = True
                        await asyncio.sleep(one_way_ms / 1000.0)
                    try:
                        await ws.send(mixed_chunk)
                        return True
                    except websockets.exceptions.ConnectionClosed:
                        return False

                async def _stream_pcm(pcm: bytes, stop_on: asyncio.Event | None = None) -> bool:
                    for off in range(0, len(pcm), chunk_bytes):
                        if recv_done.is_set():
                            return False
                        if stop_on is not None and stop_on.is_set():
                            return True
                        chunk = pcm[off : off + chunk_bytes]
                        if len(chunk) < chunk_bytes:
                            chunk = chunk + bytes(chunk_bytes - len(chunk))
                        if not await _send_chunk(chunk):
                            return False
                    return True

                # 1. Stream Turn 1 speech (break early if pre_tts_llm trigger fires during trailing silence)
                if not await _stream_pcm(t1_pcm, stop_on=switch1_ready if switch_trigger == "pre_tts_llm" else None):
                    return

                # 2. Keep streaming echo-coupled silence until >= 300 ms Turn-1 audio received
                w_deadline = time.perf_counter() + 12.0
                while not switch1_ready.is_set() and not recv_done.is_set() and time.perf_counter() < w_deadline:
                    if not await _send_chunk(zero_chunk):
                        return

                if not switch1_ready.is_set():
                    return

                # 3. Mid-Turn-1 TTS: switch mode to whisper_loop
                phase = "switching1"
                switch1_sent_t = time.perf_counter()
                try:
                    await ws.send(json.dumps({"type": "pipeline.mode", "mode": "whisper_loop"}))
                except websockets.exceptions.ConnectionClosed:
                    switch1_sent_t = None
                    return
                except BaseException:
                    switch1_sent_t = None
                    raise

                # Wait for interrupted + pipeline.mode("whisper_loop") while streaming mic
                sw_deadline = time.perf_counter() + 4.0
                while not switch1_done.is_set() and not recv_done.is_set() and time.perf_counter() < sw_deadline:
                    if not await _send_chunk(zero_chunk):
                        return

                # 4. Verify 150 ms drain + redundant same-mode switch is a no-op
                try:
                    await ws.send(json.dumps({"type": "pipeline.mode", "mode": "whisper_loop"}))
                except websockets.exceptions.ConnectionClosed:
                    return
                for _ in range(8):
                    if not await _send_chunk(zero_chunk):
                        return

                # 5. Stream Turn 2 speech in whisper_loop mode
                phase = "turn2"
                if not await _stream_pcm(t2_pcm):
                    return
                t2_send_done.set()

                # Keep streaming echo-coupled silence until Turn 2 TTS finishes
                t2_deadline = time.perf_counter() + 18.0
                while not t2_complete.is_set() and not recv_done.is_set() and time.perf_counter() < t2_deadline:
                    if not await _send_chunk(zero_chunk):
                        return

                # 6. Switch back to pipecat before disconnecting to verify reconnect persistence
                phase = "switching2"
                switch2_sent_t = time.perf_counter()
                try:
                    await ws.send(json.dumps({"type": "pipeline.mode", "mode": "pipecat"}))
                except websockets.exceptions.ConnectionClosed:
                    switch2_sent_t = None
                    return
                except BaseException:
                    switch2_sent_t = None
                    raise
                sw2_deadline = time.perf_counter() + 4.0
                while not switch2_done.is_set() and not recv_done.is_set() and time.perf_counter() < sw2_deadline:
                    await asyncio.sleep(0.02)

            async def _receiver():
                nonlocal first_ws_json
                nonlocal t1_stt_final_t, t1_first_audio_t, t1_audio_bytes, t1_audio_frames, t1_tts_start_count
                nonlocal switch1_interrupted_t, switch1_mode_t, switch1_interrupted_msg, switch1_mode_msg
                nonlocal post_switch1_t1_frames, post_switch1_t1_bytes
                nonlocal t2_stt_final_t, t2_first_audio_t, t2_last_audio_t, t2_audio_bytes, t2_audio_frames
                nonlocal post_t2_false_bargeins
                nonlocal switch2_interrupted_t, switch2_mode_t

                deadline = time.perf_counter() + 40.0
                try:
                    while time.perf_counter() < deadline:
                        if switch2_done.is_set():
                            break
                        if t2_send_done.is_set() and t2_last_audio_t is not None and not t2_complete.is_set() and (time.perf_counter() - t2_last_audio_t) >= 0.8:
                            t2_complete.set()
                        try:
                            msg = await asyncio.wait_for(ws.recv(), timeout=0.1)
                        except asyncio.TimeoutError:
                            continue
                        except websockets.exceptions.ConnectionClosed:
                            break

                        now = time.perf_counter()
                        if isinstance(msg, (bytes, bytearray, memoryview)):
                            try:
                                msg_b = memoryview(msg).cast("B")
                            except (BufferError, TypeError, ValueError):
                                continue
                            if phase == "turn1":
                                if t1_first_audio_t is None:
                                    t1_first_audio_t = now
                                t1_audio_bytes += len(msg_b)
                                t1_audio_frames += 1
                                speaker_q.extend(msg_b)
                                if switch_trigger == "tts" and t1_audio_bytes >= switch_trigger_bytes and not switch1_ready.is_set():
                                    switch1_ready.set()
                            elif phase == "switching1":
                                if switch1_interrupted_t is not None:
                                    post_switch1_t1_frames += 1
                                    post_switch1_t1_bytes += len(msg_b)
                                else:
                                    t1_audio_bytes += len(msg_b)
                                    t1_audio_frames += 1
                                    speaker_q.extend(msg_b)
                            elif phase == "turn2":
                                if t2_first_audio_t is None:
                                    t2_first_audio_t = now
                                t2_last_audio_t = now
                                t2_audio_bytes += len(msg_b)
                                t2_audio_frames += 1
                                speaker_q.extend(msg_b)
                        elif isinstance(msg, str):
                            try:
                                ev = json.loads(msg)
                            except (json.JSONDecodeError, TypeError):
                                continue
                            if not isinstance(ev, Mapping):
                                continue
                            ev = dict(ev)
                            ws_json_log.append(ev)
                            if first_ws_json is None:
                                first_ws_json = ev
                            etype = ev.get("type")
                            if etype == "stt.final":
                                if t1_stt_final_t is None:
                                    t1_stt_final_t = now
                                    if switch_trigger == "pre_tts_llm" and not switch1_ready.is_set():
                                        switch1_ready.set()
                                else:
                                    t2_stt_final_t = now
                            elif etype == "tts.start":
                                if phase in ("turn1", "switching1"):
                                    t1_tts_start_count += 1
                            elif etype == "interrupted":
                                speaker_q.clear()
                                if phase == "switching1" and switch1_sent_t is not None and switch1_interrupted_t is None:
                                    switch1_interrupted_t = now
                                    switch1_interrupted_msg = ev
                                elif phase == "turn2":
                                    post_t2_false_bargeins += 1
                                elif phase == "switching2" and switch2_sent_t is not None and switch2_interrupted_t is None:
                                    switch2_interrupted_t = now
                            elif etype == "pipeline.mode":
                                if phase == "switching1" and switch1_sent_t is not None and ev.get("mode") == "whisper_loop":
                                    switch1_mode_t = now
                                    switch1_mode_msg = ev
                                    switch1_done.set()
                                elif phase == "switching2" and switch2_sent_t is not None and ev.get("mode") == "pipecat":
                                    switch2_mode_t = now
                                    switch2_done.set()
                finally:
                    recv_done.set()

            sender_task = asyncio.create_task(_sender())
            recv_task = asyncio.create_task(_receiver())
            try:
                await asyncio.gather(sender_task, recv_task)
            finally:
                for task in (sender_task, recv_task):
                    if not task.done():
                        task.cancel()
                await asyncio.gather(sender_task, recv_task, return_exceptions=True)

        # Client 2 reconnect check: verify pipeline.mode = "pipecat" persists with 0 stale bytes
        await asyncio.sleep(0.05)
        async with websockets.connect(url, max_size=None) as ws2:
            for _ in range(5):
                try:
                    m = await asyncio.wait_for(ws2.recv(), timeout=3.0)
                except (websockets.exceptions.ConnectionClosed, asyncio.TimeoutError):
                    break
                if isinstance(m, (bytes, bytearray, memoryview)):
                    try:
                        reconnect_stale_audio_bytes += len(memoryview(m).cast("B"))
                    except (BufferError, TypeError, ValueError):
                        continue
                elif isinstance(m, str):
                    try:
                        parsed = json.loads(m)
                    except (json.JSONDecodeError, TypeError):
                        continue
                    if not isinstance(parsed, Mapping):
                        continue
                    reconnect_first_msg = dict(parsed)
                    break

        bargein_proc = _find_processor(pipeline, "AcousticBargeIn")
        stt_proc = _find_processor(pipeline, "FasterWhisperSTT")
        llm_proc = _find_processor(pipeline, "LocalLLM")
        tts_proc = _find_processor(pipeline, "PiperTTS")
        ec_proc = _find_processor(pipeline, "EchoCancelIn")

        ev_counts: dict[str, int] = {}
        stt_finals: list[str] = []
        emitted_modes: list[str] = []
        for _t, ev in events:
            et = str(ev.get("type", ""))
            ev_counts[et] = ev_counts.get(et, 0) + 1
            if et == "stt.final":
                stt_finals.append(str(ev.get("text", "")))
            elif et == "pipeline.mode":
                emitted_modes.append(str(ev.get("mode", "")))

        ws_modes = [str(m.get("mode", "")) for m in ws_json_log if m.get("type") == "pipeline.mode"]

        t1_stt_to_audio_ms = (
            round(max(0.0, (t1_first_audio_t - t1_stt_final_t) * 1000.0), 2)
            if (t1_stt_final_t is not None and t1_first_audio_t is not None)
            else None
        )
        t2_stt_to_audio_ms = (
            round(max(0.0, (t2_first_audio_t - t2_stt_final_t) * 1000.0), 2)
            if (t2_stt_final_t is not None and t2_first_audio_t is not None)
            else None
        )
        sw1_inter_ms = (
            round(max(0.0, (switch1_interrupted_t - switch1_sent_t) * 1000.0), 2)
            if (switch1_sent_t is not None and switch1_interrupted_t is not None)
            else None
        )
        sw1_mode_ms = (
            round(max(0.0, (switch1_mode_t - switch1_sent_t) * 1000.0), 2)
            if (switch1_sent_t is not None and switch1_mode_t is not None)
            else None
        )
        sw2_mode_ms = (
            round(max(0.0, (switch2_mode_t - switch2_sent_t) * 1000.0), 2)
            if (switch2_sent_t is not None and switch2_mode_t is not None)
            else None
        )
        sw1_order_ok = (
            switch1_interrupted_t is not None
            and switch1_mode_t is not None
            and switch1_interrupted_t <= switch1_mode_t
        )

        llm_cancelled = int(getattr(llm_proc, "cancelled", 0)) if llm_proc else 0
        t1_ok = (
            (t1_audio_bytes == 0 and t1_audio_frames == 0 and t1_tts_start_count == 0 and llm_cancelled >= 1)
            if switch_trigger == "pre_tts_llm"
            else (t1_stt_to_audio_ms is not None and t1_stt_to_audio_ms < 1000.0)
        )
        passed = (
            first_ws_json == {"type": "pipeline.mode", "mode": "pipecat"}
            and ws_modes == ["pipecat", "whisper_loop", "pipecat"]
            and emitted_modes == ["pipecat", "whisper_loop", "pipecat"]
            and t1_ok
            and switch1_interrupted_msg == {"type": "interrupted", "source": "mode_switch"}
            and switch1_mode_msg == {"type": "pipeline.mode", "mode": "whisper_loop"}
            and sw1_order_ok
            and sw1_inter_ms is not None
            and sw1_inter_ms < 250.0
            and post_switch1_t1_frames == 0
            and t2_stt_to_audio_ms is not None
            and t2_stt_to_audio_ms < 1000.0
            and t2_audio_frames > 0
            and post_t2_false_bargeins == 0
            and reconnect_first_msg == {"type": "pipeline.mode", "mode": "pipecat"}
            and reconnect_stale_audio_bytes == 0
            and (llm_proc.errors == 0 if llm_proc else True)
            and (getattr(tts_proc, "errors", 0) == 0 if tts_proc else True)
        )

        return {
            "profile": name,
            "switch_trigger": switch_trigger,
            "wire_sr": wire_sr,
            "one_way_ms": one_way_ms,
            "jitter_ms": jitter_ms,
            "loss_pct": loss_pct,
            "echo_db": echo_db,
            "echo_delay_ms": echo_delay_ms,
            "rt60_ms": rt60_ms,
            "chunks_dropped": chunks_dropped,
            "echo_chunks_mixed": echo_chunks_mixed,
            "first_ws_json": first_ws_json,
            "ws_pipeline_modes": ws_modes,
            "emitted_modes": emitted_modes,
            "stt_finals": stt_finals,
            "turn1": {
                "stt_final_to_first_ws_audio_ms": t1_stt_to_audio_ms,
                "audio_frames": t1_audio_frames,
                "audio_bytes": t1_audio_bytes,
                "tts_start_count": t1_tts_start_count,
                "llm_cancelled": llm_cancelled,
            },
            "mode_switch_to_whisper_loop": {
                "send_to_interrupted_ms": sw1_inter_ms,
                "send_to_mode_ms": sw1_mode_ms,
                "interrupted_before_mode": sw1_order_ok,
                "interrupted_msg": switch1_interrupted_msg,
                "mode_msg": switch1_mode_msg,
                "post_interrupted_t1_frames": post_switch1_t1_frames,
                "post_interrupted_t1_bytes": post_switch1_t1_bytes,
            },
            "turn2_whisper_loop": {
                "stt_final_to_first_ws_audio_ms": t2_stt_to_audio_ms,
                "audio_frames": t2_audio_frames,
                "audio_bytes": t2_audio_bytes,
                "audio_duration_s": round(t2_audio_bytes / float(2 * wire_sr), 2),
                "post_turn2_false_bargeins": post_t2_false_bargeins,
            },
            "mode_switch_back_and_reconnect": {
                "send_to_mode_ms": sw2_mode_ms,
                "reconnect_first_msg": reconnect_first_msg,
                "reconnect_stale_audio_bytes": reconnect_stale_audio_bytes,
            },
            "acoustic_bargein_triggers": bargein_proc.bargeins if bargein_proc else None,
            "echo_cancel_gated_frames": getattr(ec_proc, "gated", None),
            "speak_state_event_counts": ev_counts,
            "pass": passed,
        }
    finally:
        try:
            await worker.queue_frame(EndFrame())
            await asyncio.wait_for(server_task, timeout=10.0)
        except BaseException:
            if not server_task.done():
                server_task.cancel()
            await asyncio.gather(server_task, return_exceptions=True)


def main() -> int:
    os.environ.setdefault("VS_WHISPER_LOOP_PROFILE", "fast")
    os.environ["VS_VAD"] = "silero"
    os.environ["VS_WHISPER_STT"] = "faster"
    os.environ["VS_WHISPER_LLM"] = "llama"
    os.environ["VS_WHISPER_TTS"] = "piper"

    clip1 = ROOT / "fixtures" / "audio" / "probe_clip_24k.pcm"
    clip2 = ROOT / "fixtures" / "audio" / "synth_pause_clip_24k.pcm"
    if not clip1.is_file() or not clip2.is_file():
        print(f"Missing fixtures: {clip1} / {clip2}", file=sys.stderr)
        return 2

    t_pre0 = time.perf_counter()
    preload = wl.preload_models(parallel=True, warmup=True)
    preload_wall_ms = round(max(0.0, (time.perf_counter() - t_pre0) * 1000.0), 2)

    profiles = [
        dict(
            name="mode_switch_hf_16k_reverb",
            wire_sr=16000,
            one_way_ms=0.0,
            jitter_ms=0.0,
            loss_pct=0.0,
            seed=195,
        ),
        dict(
            name="mode_switch_hf_3g_8k_reverb",
            wire_sr=8000,
            one_way_ms=90.0,
            jitter_ms=30.0,
            loss_pct=5.0,
            seed=195,
        ),
        dict(
            name="mode_switch_hf_3g_8k_reverb_mid_pre_tts_llm",
            wire_sr=8000,
            one_way_ms=90.0,
            jitter_ms=30.0,
            loss_pct=5.0,
            switch_trigger="pre_tts_llm",
            seed=197,
        ),
    ]

    results = []
    for prof in profiles:
        res = asyncio.run(run_mode_switch_profile(clip1_path=clip1, clip2_path=clip2, **prof))
        results.append(dict(res) if isinstance(res, Mapping) else res)

    all_pass = bool(results) and all(isinstance(r, Mapping) and r.get("pass") is True for r in results)
    report = {
        "probe": "pipecat_ws_mode_switch_probe",
        "scope": "loopback 127.0.0.1 WS, real local CPU Silero/Whisper/llama.cpp/Piper, simulated client-side 3G + RIR echo",
        "resampler_backend": RESAMPLER_BACKEND,
        "preload_wall_ms": preload_wall_ms,
        "preload": preload,
        "all_pass": all_pass,
        "profiles": results,
    }

    out_path = ROOT / "probe-results" / "pipecat_ws_mode_switch_probe.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2, allow_nan=False))
    return 0 if all_pass else 1


if __name__ == "__main__":
    raise SystemExit(main())
