"""Rapid back-to-back multi-barge-in loopback WS probe (2 consecutive mid-TTS acoustic barge-ins -> clean Turn 3).

Verifies over a single live loopback WebSocket (SingleClientWebsocketServerTransport +
RawPcmSpeakSerializer) in hands_free=True mode (HANDS_FREE_ECHO_DEFAULTS: MDF EchoCancelIn,
VS_VAD_STOP_SECS=0.3, BotSpeechMonitor, AcousticBargeIn, SpeakStateBridge) with real local
CPU models (Silero VAD, faster-whisper tiny.en, llama.cpp Qwen2.5-0.5B, Piper en_US-lessac-low)
and ZERO explicit client JSON bargein control messages:

  1. Turn 1: User speaks probe_clip_24k.pcm [0.00s..2.15s] + 1.0 s silence ->
     FasterWhisperSTT emits Turn-1 stt.final -> LocalLLM + PiperTTS stream Turn-1 audio
     over WS while Turn-1 playback is coupled back into the mic via a simulated
     reverberant room echo path (-12 dB, 40 ms delay, RT60=400 ms).
  2. Barge-in #1 (mid-Turn-1 TTS -> Turn 2):
     - After >= 300 ms of Turn-1 TTS audio arrives on the WS wire, inject Turn-2 speech
       (probe_clip_24k.pcm [0.00s..2.15s]) + 1.0 s silence mixed with live Turn-1
       reverberant echo -> AcousticBargeIn fires 1st InterruptionFrame (WS receives
       'interrupted'), cutting Turn-1 TTS (PlaybackRef.cut() #1).
     - FasterWhisperSTT emits Turn-2 stt.final -> LocalLLM + PiperTTS stream Turn-2 audio
       over WS while Turn-2 playback is coupled back into the mic via the same echo path.
  3. Barge-in #2 (mid-Turn-2 TTS -> Turn 3):
     - After >= 300 ms of Turn-2 TTS audio arrives on the WS wire, inject Turn-3 speech
       (synth_pause_clip_24k.pcm [0.32s..2.40s], "What is the weather like in Lagos?")
       + 1.0 s silence mixed with live Turn-2 reverberant echo -> AcousticBargeIn fires
       2nd InterruptionFrame (WS receives 'interrupted'), cutting Turn-2 TTS
       (PlaybackRef.cut() #2).
  4. Turn 3 clean completion + echo-only tail:
     - FasterWhisperSTT emits Turn-3 stt.final -> LocalLLM + PiperTTS stream full Turn-3
       TTS audio over WS with sub-1s stt_final -> first_ws_audio latency.
     - Turn-3 playback is coupled back into the mic through the same reverberant room
       echo path (-12 dB, 40 ms, RT60=400 ms) with 0 post-barge-in false acoustic
       barge-ins and 0 spurious echo transcripts, proving MDF EchoCancelIn remains
       converged across repeated PlaybackRef.cut() transitions.

Runs two profiles:
  - hands_free_16k_reverb_rapid_multi_bargein: 16 kHz wire, 0 ms RTT, 0% drop, -12 dB / 40 ms / RT60=400 ms
  - hands_free_3g_8k_reverb_rapid_multi_bargein: 8 kHz phone-width wire, simulated 3G uplink
    90 +/- 30 ms jitter, 5% drop, -12 dB / 40 ms / RT60=400 ms

Scope honesty: loopback 127.0.0.1 WebSocket with real local CPU models; 3G network
RTT/jitter/loss and reverberant room echo coupling are deterministically simulated
client-side (not a real room, speaker, microphone, or cellular WAN link).
"""

from __future__ import annotations

import asyncio
import collections
from collections.abc import Mapping
import json
import math
import os
import random
import socket
import sys
import time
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


def _validate_pos_int(value: int, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0 or value > sys.maxsize:
        raise ValueError(f"{name} must be a positive int <= {sys.maxsize}, got {value!r}")
    return value


def _validate_finite(
    value: float,
    name: str,
    *,
    min_val: float | None = None,
    max_val: float | None = None,
    strict_min: bool = False,
) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite number, got {value!r}")
    try:
        v = float(value)
    except OverflowError as exc:
        raise ValueError(f"{name} must be a finite number, got {value!r}") from exc
    if not math.isfinite(v):
        raise ValueError(f"{name} must be a finite number, got {value!r}")
    if min_val is not None and (v <= min_val if strict_min else v < min_val):
        op = ">" if strict_min else ">="
        raise ValueError(f"{name} must be {op} {min_val}, got {value!r}")
    if max_val is not None and v > max_val:
        raise ValueError(f"{name} must be <= {max_val}, got {value!r}")
    return v


def _load_slice_at_sr(path: Path, target_sr: int, start_secs: float, end_secs: float) -> bytes:
    _validate_pos_int(target_sr, "target_sr")
    _validate_finite(start_secs, "start_secs", min_val=0.0)
    _validate_finite(end_secs, "end_secs", min_val=start_secs, strict_min=True)
    raw = path.read_bytes()
    if len(raw) % 2:
        raw = raw[:-1]
    if not raw:
        raise ValueError(f"clip {path} is empty")
    src_sr = 24000
    try:
        s0_f = start_secs * src_sr
        s1_f = end_secs * src_sr
    except OverflowError as exc:
        raise ValueError(f"slice bounds overflow finite samples for {path}") from exc
    if not (math.isfinite(s0_f) and math.isfinite(s1_f)):
        raise ValueError(f"slice bounds overflow finite samples for {path}")
    s0 = int(s0_f)
    s1 = int(s1_f)
    sliced = raw[s0 * 2 : s1 * 2]
    if len(sliced) < 2:
        raise ValueError(f"clip {path} slice [{start_secs}, {end_secs}] is empty")
    return resample_pcm16_mono(sliced, src_sr, target_sr)


def _silence(target_sr: int, secs: float) -> bytes:
    _validate_pos_int(target_sr, "target_sr")
    _validate_finite(secs, "secs", min_val=0.0)
    try:
        n_f = secs * target_sr
    except OverflowError as exc:
        raise ValueError(f"silence duration overflows finite samples: {secs!r}") from exc
    if not math.isfinite(n_f):
        raise ValueError(f"silence duration overflows finite samples: {secs!r}")
    return np.zeros(int(round(n_f)), dtype=np.int16).tobytes()


def _find_processor(pipeline, cls_name: str):
    for proc in getattr(pipeline, "_processors", ()):
        if type(proc).__name__ == cls_name:
            return proc
    return None


def _build_reverb_rir(sr: int, rt60_ms: float, seed: int = 77) -> np.ndarray:
    _validate_pos_int(sr, "sr")
    _validate_finite(rt60_ms, "rt60_ms", min_val=0.0)
    if isinstance(seed, bool) or not isinstance(seed, int) or seed < 0:
        raise ValueError(f"seed must be a non-negative int, got {seed!r}")
    if rt60_ms <= 0.0:
        return np.array([1.0], dtype=np.float32)
    rt60 = rt60_ms / 1000.0
    try:
        n_f = sr * rt60
    except OverflowError as exc:
        raise ValueError("reverb RIR length overflows finite bounds") from exc
    if not math.isfinite(n_f):
        raise ValueError("reverb RIR length overflows finite bounds")
    n = max(1, int(n_f))
    t = np.arange(n, dtype=np.float64) / float(sr)
    tail = np.random.default_rng(seed).normal(0.0, 1.0, n) * (10.0 ** (-3.0 * t / rt60))
    tail[0] = 0.0
    norm = float(np.sqrt(np.sum(tail ** 2)))
    if norm > 0.0:
        tail *= 0.7 / norm
    tail[0] = 0.7
    total = float(np.sqrt(np.sum(tail ** 2)))
    return (tail / total).astype(np.float32)


class _StreamingEchoPath:
    def __init__(self, sr: int, echo_db: float, delay_ms: float, rt60_ms: float, seed: int = 77) -> None:
        _validate_pos_int(sr, "sr")
        _validate_finite(echo_db, "echo_db")
        _validate_finite(delay_ms, "delay_ms", min_val=0.0)
        _validate_finite(rt60_ms, "rt60_ms", min_val=0.0)
        if isinstance(seed, bool) or not isinstance(seed, int) or seed < 0:
            raise ValueError(f"seed must be a non-negative int, got {seed!r}")
        try:
            gain = 10.0 ** (echo_db / 20.0)
            delay_f = sr * delay_ms / 1000.0
        except OverflowError as exc:
            raise ValueError("echo path parameters overflow finite bounds") from exc
        if not (math.isfinite(gain) and math.isfinite(delay_f)):
            raise ValueError("echo path parameters overflow finite bounds")
        self.gain = float(gain)
        self.delay_samples = int(delay_f)
        self.rir = _build_reverb_rir(sr, rt60_ms, seed=seed)
        self._delay_buf: collections.deque[float] = collections.deque([0.0] * self.delay_samples)
        self._hist = np.zeros(max(0, len(self.rir) - 1), dtype=np.float32)

    def process(self, speaker_chunk: np.ndarray) -> np.ndarray:
        if len(speaker_chunk) == 0:
            return np.zeros(0, dtype=np.float32)
        if not np.all(np.isfinite(speaker_chunk)):
            raise ValueError("speaker_chunk must contain finite samples")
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


async def run_rapid_multi_bargein_profile(
    name: str,
    clip1_path: Path,
    clip2_path: Path,
    wire_sr: int,
    one_way_ms: float,
    jitter_ms: float,
    loss_pct: float,
    bargein_after_ms: float = 300.0,
    seed: int = 192,
    echo_db: float = -12.0,
    echo_delay_ms: float = 40.0,
    rt60_ms: float = 400.0,
) -> dict:
    if not isinstance(name, str) or not name.strip() or _has_control_chars(name):
        raise ValueError(f"name must be a non-empty string without control chars, got {name!r}")
    if isinstance(seed, bool) or not isinstance(seed, int) or seed < 0:
        raise ValueError(f"seed must be a non-negative int, got {seed!r}")
    _validate_pos_int(wire_sr, "wire_sr")
    _validate_finite(one_way_ms, "one_way_ms", min_val=0.0)
    _validate_finite(jitter_ms, "jitter_ms", min_val=0.0)
    _validate_finite(loss_pct, "loss_pct", min_val=0.0, max_val=100.0)
    _validate_finite(bargein_after_ms, "bargein_after_ms", min_val=0.0)
    _validate_finite(echo_db, "echo_db")
    _validate_finite(echo_delay_ms, "echo_delay_ms", min_val=0.0)
    _validate_finite(rt60_ms, "rt60_ms", min_val=0.0)
    try:
        chunk_samples_f = wire_sr * 0.020
        bargein_trigger_f = wire_sr * 2 * (bargein_after_ms / 1000.0)
        echo_gain_f = 10.0 ** (echo_db / 20.0)
    except OverflowError as exc:
        raise ValueError("wire/bargein/echo timing parameters overflow finite bounds") from exc
    if not (math.isfinite(chunk_samples_f) and math.isfinite(bargein_trigger_f) and math.isfinite(echo_gain_f)):
        raise ValueError("wire/bargein/echo timing parameters overflow finite bounds")
    chunk_samples = int(chunk_samples_f)
    if chunk_samples <= 0:
        raise ValueError(f"wire_sr={wire_sr!r} yields invalid 20 ms chunk size")
    chunk_bytes = chunk_samples * 2
    bargein_trigger_bytes = int(bargein_trigger_f)
    rng = random.Random(seed)
    t1_pcm = _load_slice_at_sr(clip1_path, wire_sr, start_secs=0.0, end_secs=2.15) + _silence(wire_sr, 1.0)
    t2_pcm = _load_slice_at_sr(clip1_path, wire_sr, start_secs=0.0, end_secs=2.15) + _silence(wire_sr, 1.0)
    t3_pcm = _load_slice_at_sr(clip2_path, wire_sr, start_secs=0.32, end_secs=2.40) + _silence(wire_sr, 1.0)
    port = _free_port()

    events: list[tuple[float, dict]] = []

    def _emit(ev: Mapping) -> None:
        if isinstance(ev, Mapping):
            events.append((time.perf_counter(), dict(ev)))

    saved_env = dict(os.environ)
    try:
        transport, pipeline, worker = build_ws_worker(
            host="127.0.0.1",
            port=port,
            mode="pipecat",
            audio_in_sample_rate=wire_sr,
            audio_out_sample_rate=wire_sr,
            pipeline_sample_rate=16000,
            use_real_local=True,
            hands_free=True,
            emit=_emit,
            forward_speak_events=True,
        )
    finally:
        os.environ.clear()
        os.environ.update(saved_env)

    llm_proc = _find_processor(pipeline, "LocalLLM")
    tts_proc = _find_processor(pipeline, "PiperTTS")
    ec_proc = _find_processor(pipeline, "EchoCancelIn")
    ab_proc = _find_processor(pipeline, "AcousticBargeIn")

    ready = asyncio.Event()

    @transport.event_handler("on_websocket_ready")
    async def _on_ready(_transport):
        ready.set()

    runner = WorkerRunner(handle_sigint=False)
    await runner.add_workers(worker)
    server_task = asyncio.create_task(runner.run())

    bargein1_ready = asyncio.Event()
    bargein2_ready = asyncio.Event()
    stream_done = asyncio.Event()
    recv_done = asyncio.Event()

    t1_stt_final_t: float | None = None
    t1_first_audio_t: float | None = None
    bargein1_inject_t: float | None = None
    t1_interrupted_t: float | None = None

    t2_stt_final_t: float | None = None
    t2_first_audio_t: float | None = None
    bargein2_inject_t: float | None = None
    t2_interrupted_t: float | None = None

    t3_stt_final_t: float | None = None
    t3_first_audio_t: float | None = None
    t3_last_audio_t: float | None = None

    t1_audio_bytes = 0
    t1_audio_frames = 0
    t1_tts_start_count = 0
    t1_post_interrupted_audio_frames = 0

    t2_audio_bytes = 0
    t2_audio_frames = 0
    t2_tts_start_count = 0
    t2_post_interrupted_audio_frames = 0

    t3_audio_bytes = 0
    t3_audio_frames = 0
    t3_tts_start_count = 0

    t1_interrupted_msgs = 0
    t2_interrupted_msgs = 0
    post_bargein2_interrupted_msgs = 0

    chunks_dropped = 0
    echo_chunks_mixed = 0
    ws_json_msgs: list[tuple[float, dict]] = []
    stt_final_texts: list[str] = []

    echo_pending: collections.deque[float] = collections.deque()
    echo_path = _StreamingEchoPath(wire_sr, echo_db, echo_delay_ms, rt60_ms, seed=seed)

    def _mix_echo(chunk_pcm: bytes) -> bytes:
        nonlocal echo_chunks_mixed
        near = np.frombuffer(chunk_pcm, dtype=np.int16).astype(np.float32)
        n = len(near)
        spk = np.zeros(n, dtype=np.float32)
        avail = min(n, len(echo_pending))
        if avail > 0:
            for i in range(avail):
                spk[i] = echo_pending.popleft()
            echo_chunks_mixed += 1
        echo = echo_path.process(spk)
        mixed = np.clip(near + echo, -32768.0, 32767.0).astype(np.int16)
        return mixed.tobytes()

    try:
        await asyncio.wait_for(ready.wait(), timeout=10.0)
        async with websockets.connect(f"ws://127.0.0.1:{port}", max_size=None) as ws:
            async def _sender():
                nonlocal chunks_dropped, bargein1_inject_t, bargein2_inject_t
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
                    # Advance local speaker playback and room echo before simulated uplink packet drop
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

                async def _stream_pcm(pcm: bytes) -> bool:
                    for off in range(0, len(pcm), chunk_bytes):
                        if recv_done.is_set():
                            return False
                        chunk = pcm[off : off + chunk_bytes]
                        if len(chunk) < chunk_bytes:
                            chunk = chunk + bytes(chunk_bytes - len(chunk))
                        if not await _send_chunk(chunk):
                            return False
                    return True

                try:
                    # Phase 1: Turn 1 speech
                    if not await _stream_pcm(t1_pcm):
                        return

                    # Wait for Turn-1 TTS audio >= bargein_trigger_bytes while streaming echo-coupled mic
                    wait1_deadline = time.perf_counter() + 10.0
                    while not bargein1_ready.is_set() and not recv_done.is_set() and time.perf_counter() < wait1_deadline:
                        if not await _send_chunk(zero_chunk):
                            return
                    if recv_done.is_set():
                        return

                    # Phase 2: Barge-in #1 (Turn 2 speech during Turn-1 TTS)
                    bargein1_inject_t = time.perf_counter()
                    if not await _stream_pcm(t2_pcm):
                        return

                    # Wait for Turn-2 TTS audio >= bargein_trigger_bytes while streaming echo-coupled mic
                    wait2_deadline = time.perf_counter() + 10.0
                    while not bargein2_ready.is_set() and not recv_done.is_set() and time.perf_counter() < wait2_deadline:
                        if not await _send_chunk(zero_chunk):
                            return
                    if recv_done.is_set():
                        return

                    # Phase 3: Barge-in #2 (Turn 3 speech during Turn-2 TTS)
                    bargein2_inject_t = time.perf_counter()
                    if not await _stream_pcm(t3_pcm):
                        return
                    stream_done.set()

                    # Phase 4: stream echo-coupled mic until Turn-3 playback completes
                    while not recv_done.is_set():
                        if not await _send_chunk(zero_chunk):
                            break
                finally:
                    stream_done.set()

            async def _receiver():
                nonlocal t1_stt_final_t, t1_first_audio_t, t1_interrupted_t
                nonlocal t2_stt_final_t, t2_first_audio_t, t2_interrupted_t
                nonlocal t3_stt_final_t, t3_first_audio_t, t3_last_audio_t
                nonlocal t1_audio_bytes, t1_audio_frames, t1_tts_start_count, t1_post_interrupted_audio_frames
                nonlocal t2_audio_bytes, t2_audio_frames, t2_tts_start_count, t2_post_interrupted_audio_frames
                nonlocal t3_audio_bytes, t3_audio_frames, t3_tts_start_count
                nonlocal t1_interrupted_msgs, t2_interrupted_msgs, post_bargein2_interrupted_msgs

                deadline = time.perf_counter() + 50.0
                try:
                    while time.perf_counter() < deadline:
                        try:
                            raw = await asyncio.wait_for(ws.recv(), timeout=0.35)
                        except asyncio.TimeoutError:
                            if stream_done.is_set() and t3_first_audio_t is not None and t3_last_audio_t is not None:
                                if (time.perf_counter() - t3_last_audio_t) >= 0.9:
                                    break
                            continue
                        except websockets.exceptions.ConnectionClosed:
                            break

                        now = time.perf_counter()
                        if isinstance(raw, str):
                            try:
                                msg = json.loads(raw)
                            except (json.JSONDecodeError, TypeError):
                                continue
                            if not isinstance(msg, Mapping):
                                continue
                            msg = dict(msg)
                            ws_json_msgs.append((now, msg))
                            mtype = msg.get("type")
                            if mtype == "stt.final":
                                text = str(msg.get("text", "")).strip()
                                stt_final_texts.append(text)
                                if len(stt_final_texts) == 1:
                                    t1_stt_final_t = now
                                elif len(stt_final_texts) == 2:
                                    t2_stt_final_t = now
                                elif len(stt_final_texts) == 3:
                                    t3_stt_final_t = now
                            elif mtype == "tts.start":
                                if t2_stt_final_t is None:
                                    t1_tts_start_count += 1
                                elif t3_stt_final_t is None:
                                    t2_tts_start_count += 1
                                else:
                                    t3_tts_start_count += 1
                            elif mtype == "interrupted":
                                if bargein1_inject_t is not None and t2_stt_final_t is None and t1_interrupted_t is None:
                                    t1_interrupted_t = now
                                    t1_interrupted_msgs += 1
                                elif (
                                    bargein2_inject_t is not None
                                    and t2_stt_final_t is not None
                                    and t3_stt_final_t is None
                                    and t2_interrupted_t is None
                                ):
                                    t2_interrupted_t = now
                                    t2_interrupted_msgs += 1
                                else:
                                    post_bargein2_interrupted_msgs += 1
                        elif isinstance(raw, (bytes, bytearray, memoryview)):
                            try:
                                raw_bytes = memoryview(raw).cast("B").tobytes()
                            except (BufferError, TypeError, ValueError):
                                continue
                            even_bytes = raw_bytes[: len(raw_bytes) & ~1]
                            if even_bytes:
                                samples = np.frombuffer(even_bytes, dtype=np.int16).astype(np.float32).tolist()
                                echo_pending.extend(samples)
                            if t2_stt_final_t is None:
                                if t1_first_audio_t is None:
                                    t1_first_audio_t = now
                                t1_audio_bytes += len(raw_bytes)
                                t1_audio_frames += 1
                                if t1_interrupted_t is not None:
                                    t1_post_interrupted_audio_frames += 1
                                if t1_audio_bytes >= bargein_trigger_bytes and not bargein1_ready.is_set():
                                    bargein1_ready.set()
                            elif t3_stt_final_t is None:
                                if t2_first_audio_t is None:
                                    t2_first_audio_t = now
                                t2_audio_bytes += len(raw_bytes)
                                t2_audio_frames += 1
                                if t2_interrupted_t is not None:
                                    t2_post_interrupted_audio_frames += 1
                                if t2_audio_bytes >= bargein_trigger_bytes and not bargein2_ready.is_set():
                                    bargein2_ready.set()
                            else:
                                if t3_first_audio_t is None:
                                    t3_first_audio_t = now
                                t3_last_audio_t = now
                                t3_audio_bytes += len(raw_bytes)
                                t3_audio_frames += 1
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
    finally:
        try:
            await worker.queue_frame(EndFrame())
            await asyncio.wait_for(server_task, timeout=5.0)
        except BaseException:
            if not server_task.done():
                server_task.cancel()
            await asyncio.gather(server_task, return_exceptions=True)

    t1_stt_to_audio_ms = (
        round(max(0.0, (t1_first_audio_t - t1_stt_final_t) * 1000.0), 2)
        if t1_stt_final_t is not None and t1_first_audio_t is not None
        else None
    )
    bargein1_to_interrupted_ms = (
        round(max(0.0, (t1_interrupted_t - bargein1_inject_t) * 1000.0), 2)
        if bargein1_inject_t is not None and t1_interrupted_t is not None
        else None
    )
    t2_stt_to_audio_ms = (
        round(max(0.0, (t2_first_audio_t - t2_stt_final_t) * 1000.0), 2)
        if t2_stt_final_t is not None and t2_first_audio_t is not None
        else None
    )
    bargein2_to_interrupted_ms = (
        round(max(0.0, (t2_interrupted_t - bargein2_inject_t) * 1000.0), 2)
        if bargein2_inject_t is not None and t2_interrupted_t is not None
        else None
    )
    t3_stt_to_audio_ms = (
        round(max(0.0, (t3_first_audio_t - t3_stt_final_t) * 1000.0), 2)
        if t3_stt_final_t is not None and t3_first_audio_t is not None
        else None
    )

    llm_cancelled = int(getattr(llm_proc, "cancelled", 0)) if llm_proc is not None else 0
    tts_stale_dropped = int(getattr(tts_proc, "stale_dropped", 0)) if tts_proc is not None else 0
    ab_triggers = int(getattr(ab_proc, "bargeins", 0)) if ab_proc is not None else 0
    ab_fast_dt = int(getattr(ab_proc, "fast_dt_bargeins", 0)) if ab_proc is not None else 0
    echo_active = ec_proc is not None
    event_types = collections.Counter(ev.get("type") for _, ev in events)

    passed = (
        len(stt_final_texts) == 3
        and t1_audio_bytes > 0
        and t1_tts_start_count >= 1
        and t1_interrupted_msgs == 1
        and bargein1_to_interrupted_ms is not None
        and bargein1_to_interrupted_ms < 1000.0
        and t2_audio_bytes > 0
        and t2_tts_start_count >= 1
        and t2_interrupted_msgs == 1
        and bargein2_to_interrupted_ms is not None
        and bargein2_to_interrupted_ms < 1000.0
        and ab_triggers == 2
        and t3_audio_bytes > 0
        and t3_tts_start_count >= 1
        and t3_stt_to_audio_ms is not None
        and t3_stt_to_audio_ms < 1000.0
        and post_bargein2_interrupted_msgs == 0
    )

    return {
        "profile": name,
        "wire_sr": wire_sr,
        "resampler_backend": RESAMPLER_BACKEND,
        "hands_free": True,
        "echo_cancel_active": echo_active,
        "network_sim": {
            "one_way_ms": one_way_ms,
            "jitter_ms": jitter_ms,
            "loss_pct": loss_pct,
            "chunks_dropped": chunks_dropped,
            "seed": seed,
        },
        "echo_sim": {
            "echo_db": echo_db,
            "delay_ms": echo_delay_ms,
            "rt60_ms": rt60_ms,
            "echo_chunks_mixed": echo_chunks_mixed,
        },
        "explicit_bargein_sent": False,
        "stt_final_count": len(stt_final_texts),
        "stt_final_texts": stt_final_texts,
        "turn1": {
            "transcript": stt_final_texts[0] if len(stt_final_texts) >= 1 else "",
            "stt_final_to_first_ws_audio_ms": t1_stt_to_audio_ms,
            "audio_bytes": t1_audio_bytes,
            "audio_frames": t1_audio_frames,
            "tts_start_count": t1_tts_start_count,
            "interrupted_ws_msgs": t1_interrupted_msgs,
            "bargein1_inject_to_interrupted_ms": bargein1_to_interrupted_ms,
            "post_interrupted_audio_frames": t1_post_interrupted_audio_frames,
        },
        "turn2": {
            "transcript": stt_final_texts[1] if len(stt_final_texts) >= 2 else "",
            "stt_final_to_first_ws_audio_ms": t2_stt_to_audio_ms,
            "audio_bytes": t2_audio_bytes,
            "audio_frames": t2_audio_frames,
            "tts_start_count": t2_tts_start_count,
            "interrupted_ws_msgs": t2_interrupted_msgs,
            "bargein2_inject_to_interrupted_ms": bargein2_to_interrupted_ms,
            "post_interrupted_audio_frames": t2_post_interrupted_audio_frames,
        },
        "turn3": {
            "transcript": stt_final_texts[2] if len(stt_final_texts) >= 3 else "",
            "stt_final_to_first_ws_audio_ms": t3_stt_to_audio_ms,
            "audio_bytes": t3_audio_bytes,
            "audio_frames": t3_audio_frames,
            "audio_secs": round(t3_audio_bytes / float(wire_sr * 2), 2),
            "tts_start_count": t3_tts_start_count,
            "post_bargein2_interrupted_ws_msgs": post_bargein2_interrupted_msgs,
        },
        "acoustic_bargein_triggers": ab_triggers,
        "acoustic_bargein_fast_dt": ab_fast_dt,
        "llm_cancelled": llm_cancelled,
        "tts_stale_dropped": tts_stale_dropped,
        "speak_state_event_counts": dict(event_types),
        "ws_json_msg_count": len(ws_json_msgs),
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
    preload_ms = wl.preload_models(parallel=True, warmup=True)

    async def _run_all() -> dict:
        return {
            "hands_free_16k_reverb_rapid_multi_bargein": await run_rapid_multi_bargein_profile(
                name="hands_free_16k_reverb_rapid_multi_bargein",
                clip1_path=clip1,
                clip2_path=clip2,
                wire_sr=16000,
                one_way_ms=0.0,
                jitter_ms=0.0,
                loss_pct=0.0,
                bargein_after_ms=300.0,
                seed=192,
                echo_db=-12.0,
                echo_delay_ms=40.0,
                rt60_ms=400.0,
            ),
            "hands_free_3g_8k_reverb_rapid_multi_bargein": await run_rapid_multi_bargein_profile(
                name="hands_free_3g_8k_reverb_rapid_multi_bargein",
                clip1_path=clip1,
                clip2_path=clip2,
                wire_sr=8000,
                one_way_ms=90.0,
                jitter_ms=30.0,
                loss_pct=5.0,
                bargein_after_ms=300.0,
                seed=192,
                echo_db=-12.0,
                echo_delay_ms=40.0,
                rt60_ms=400.0,
            ),
        }

    raw_results = asyncio.run(_run_all())
    results = {
        k: (dict(v) if isinstance(v, Mapping) else v)
        for k, v in raw_results.items()
    }
    all_passed = bool(results) and all(
        isinstance(r, Mapping) and r.get("passed") is True
        for r in results.values()
    )
    out = {
        "probe": "pipecat_ws_rapid_multi_bargein",
        "scope_honesty": (
            "Loopback 127.0.0.1 WebSocket with real local CPU models (Silero VAD, "
            "faster-whisper tiny.en, llama.cpp Qwen2.5-0.5B, Piper en_US-lessac-low); "
            "3G network RTT/jitter/loss and reverberant room echo coupling simulated client-side."
        ),
        "all_passed": all_passed,
        "preload_ms": preload_ms,
        "profiles": results,
    }
    out_path = ROOT / "probe-results" / "pipecat_ws_rapid_multi_bargein_probe.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(out, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(json.dumps(out, indent=2, allow_nan=False))
    return 0 if all_passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
