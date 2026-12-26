"""Real-audio loopback WebSocket probe for hybrid explicit JSON + acoustic barge-in coexistence.

Tests on a single live ws_server.py instance in hands_free=True mode (HANDS_FREE_ECHO_DEFAULTS:
MDF EchoCancelIn, VS_VAD_STOP_SECS=0.3, BotSpeechMonitor, AcousticBargeIn, SpeakStateBridge,
real local CPU Silero VAD + faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper
en_US-lessac-low) that explicit client JSON bargein messages and hands-free acoustic barge-in
coexist cleanly with zero correlation-ID corruption, zero double-interruption races, and
sub-1s voice-to-voice recovery across both orderings in one continuous 3-turn session:

  1. Turn 1 -> Explicit JSON {"type": "bargein", "id": "explicit-t1"} mid-TTS (after >= 300 ms
     of Turn-1 audio) -> server emits {"type": "interrupted", "id": "explicit-t1"} with 0
     post-interrupted Turn-1 frames, and Turn 2 speech immediately following triggers 0
     spurious acoustic barge-ins.
  2. Turn 2 -> Hands-free acoustic barge-in mid-TTS (Turn 3 speech injected into echo-coupled
     mic after >= 300 ms of Turn-2 audio) -> server emits {"type": "interrupted", "source": "acoustic"}
     with 0 post-interrupted Turn-2 frames.
  3. 40 ms after the acoustic interrupted message arrives — while the user is still speaking
     Turn 3 — the client ALSO sends explicit JSON {"type": "bargein", "id": "explicit-t2-overlap"}
     (simulating a redundant UI interrupt click / client-side VAD trigger). The server must ack
     {"type": "interrupted", "id": "explicit-t2-overlap"} cleanly without wiping FasterWhisperSTT's
     in-progress Turn-3 speech buffer or corrupting correlation IDs.
  4. Turn 3 ("What is the weather like in Lagos?") transcribes cleanly and streams full TTS
     audio over WS with sub-1s stt_final -> first_ws_audio latency and 0 post-barge-in false
     acoustic barge-ins under -12 dB / 40 ms / RT60=400 ms RIR echo coupling.

Runs two profiles:
  - hands_free_16k_reverb_hybrid_bargein: 16 kHz wire, 0 ms RTT, 0% drop, -12 dB / 40 ms / RT60=400 ms
  - hands_free_3g_8k_reverb_hybrid_bargein: 8 kHz phone-width wire, simulated 3G uplink
    90 +/- 30 ms jitter, 5% drop, -12 dB / 40 ms / RT60=400 ms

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
from collections.abc import Mapping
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


def _validate_pos_int(val: int, name: str) -> int:
    if isinstance(val, bool) or not isinstance(val, int) or val <= 0 or val > sys.maxsize:
        raise ValueError(f"{name} must be a positive int <= {sys.maxsize}, got {val!r}")
    return val


def _validate_finite(
    val: float,
    name: str,
    *,
    min_val: float | None = None,
    max_val: float | None = None,
    strict_min: bool = False,
) -> float:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise ValueError(f"{name} must be a finite number, got {val!r}")
    try:
        f = float(val)
    except OverflowError as exc:
        raise ValueError(f"{name} must be a finite number, got {val!r}") from exc
    if not math.isfinite(f):
        raise ValueError(f"{name} must be a finite number, got {val!r}")
    if min_val is not None:
        if strict_min and f <= min_val:
            raise ValueError(f"{name} must be > {min_val}, got {val!r}")
        if not strict_min and f < min_val:
            raise ValueError(f"{name} must be >= {min_val}, got {val!r}")
    if max_val is not None and f > max_val:
        raise ValueError(f"{name} must be <= {max_val}, got {val!r}")
    return f


def _load_slice_at_sr(path: Path, target_sr: int, start_secs: float, end_secs: float) -> bytes:
    _validate_pos_int(target_sr, "target_sr")
    _validate_finite(start_secs, "start_secs", min_val=0.0)
    _validate_finite(end_secs, "end_secs", min_val=start_secs, strict_min=True)
    raw = path.read_bytes()
    if len(raw) % 2:
        raw = raw[:-1]
    src_sr = 24000
    try:
        b0_f = start_secs * src_sr
        b1_f = end_secs * src_sr
    except OverflowError as exc:
        raise ValueError(f"slice bounds overflow finite samples for {path}") from exc
    if not (math.isfinite(b0_f) and math.isfinite(b1_f)):
        raise ValueError(f"slice bounds overflow finite samples for {path}")
    b0 = int(b0_f) * 2
    b1 = int(b1_f) * 2
    sl = raw[b0:b1]
    if not sl:
        raise ValueError(f"slice [{start_secs}, {end_secs}] from {path} is empty")
    return resample_pcm16_mono(sl, src_sr, target_sr) if target_sr != src_sr else sl


def _silence(sr: int, secs: float) -> bytes:
    _validate_pos_int(sr, "sr")
    _validate_finite(secs, "secs", min_val=0.0)
    try:
        n_f = sr * secs
    except OverflowError as exc:
        raise ValueError(f"silence duration overflows finite samples: {secs!r}") from exc
    if not math.isfinite(n_f):
        raise ValueError(f"silence duration overflows finite samples: {secs!r}")
    return bytes(int(n_f) * 2)


def _find_processor(pipeline, cls_name: str):
    for p in getattr(pipeline, "_processors", []):
        if type(p).__name__ == cls_name:
            return p
    return None


class _StreamingEchoPath:
    """Deterministic streaming reverberant room echo simulator (delay + exponential RIR)."""

    def __init__(self, sr: int, echo_db: float, delay_ms: float, rt60_ms: float, seed: int = 193):
        if isinstance(seed, bool) or not isinstance(seed, int):
            raise ValueError(f"seed must be an int, got {seed!r}")
        _validate_pos_int(sr, "sr")
        _validate_finite(echo_db, "echo_db")
        _validate_finite(delay_ms, "delay_ms", min_val=0.0)
        _validate_finite(rt60_ms, "rt60_ms", min_val=0.0)
        self.sr = sr
        try:
            gain = 10.0 ** (echo_db / 20.0)
            delay_f = sr * delay_ms / 1000.0
        except OverflowError as exc:
            raise ValueError("echo path parameters overflow finite bounds") from exc
        if not (math.isfinite(gain) and math.isfinite(delay_f)):
            raise ValueError("echo path parameters overflow finite bounds")
        self.gain = float(gain)
        self.delay_samples = max(0, int(round(delay_f)))
        self._delay_buf: collections.deque[float] = collections.deque(
            [0.0] * self.delay_samples, maxlen=max(1, self.delay_samples)
        )
        if rt60_ms > 0.0:
            try:
                n_rir_f = sr * (rt60_ms / 1000.0)
            except OverflowError as exc:
                raise ValueError("reverb RIR length overflows finite bounds") from exc
            if not math.isfinite(n_rir_f):
                raise ValueError("reverb RIR length overflows finite bounds")
            n_rir = max(1, int(round(n_rir_f)))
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
        delayed = np.empty(len(arr), dtype=np.float32)
        if self.delay_samples > 0:
            for i, s in enumerate(arr):
                self._delay_buf.append(float(s))
                delayed[i] = self._delay_buf.popleft()
        else:
            delayed[:] = arr

        if len(self.rir) == 1:
            return delayed * (self.gain * float(self.rir[0]))

        x = np.concatenate([self._hist, delayed])
        y = np.convolve(x, self.rir, mode="valid")
        self._hist = x[-(len(self.rir) - 1) :].copy()
        return (y * self.gain).astype(np.float32)


async def run_hybrid_bargein_profile(
    name: str,
    clip1_path: Path,
    clip2_path: Path,
    wire_sr: int,
    one_way_ms: float,
    jitter_ms: float,
    loss_pct: float,
    bargein_after_ms: float = 300.0,
    overlap_delay_ms: float = 40.0,
    seed: int = 193,
    echo_db: float = -12.0,
    echo_delay_ms: float = 40.0,
    rt60_ms: float = 400.0,
) -> dict:
    if not isinstance(name, str) or not name.strip() or _has_control_chars(name):
        raise ValueError(f"name must be a non-empty str without control chars, got {name!r}")
    if isinstance(seed, bool) or not isinstance(seed, int):
        raise ValueError(f"seed must be an int, got {seed!r}")
    _validate_pos_int(wire_sr, "wire_sr")
    _validate_finite(one_way_ms, "one_way_ms", min_val=0.0)
    _validate_finite(jitter_ms, "jitter_ms", min_val=0.0)
    _validate_finite(loss_pct, "loss_pct", min_val=0.0, max_val=100.0)
    _validate_finite(bargein_after_ms, "bargein_after_ms", min_val=0.0)
    _validate_finite(overlap_delay_ms, "overlap_delay_ms", min_val=0.0)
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
    explicit1_acked = asyncio.Event()
    bargein2_ready = asyncio.Event()
    acoustic2_acked = asyncio.Event()
    stream_done = asyncio.Event()
    recv_done = asyncio.Event()

    t1_stt_final_t: float | None = None
    t1_first_audio_t: float | None = None
    explicit1_send_t: float | None = None
    explicit1_ack_t: float | None = None

    t2_stt_final_t: float | None = None
    t2_first_audio_t: float | None = None
    acoustic2_inject_t: float | None = None
    acoustic2_ack_t: float | None = None
    overlap_send_t: float | None = None
    overlap_ack_t: float | None = None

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

    interrupted_msgs: list[dict] = []
    post_t3_interrupted_msgs = 0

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
            overlap_sent = False

            async def _send_overlap_once():
                nonlocal overlap_send_t, overlap_sent
                if overlap_sent:
                    return
                overlap_sent = True
                await asyncio.sleep(overlap_delay_ms / 1000.0)
                overlap_send_t = time.perf_counter()
                try:
                    await ws.send(json.dumps({"type": "bargein", "id": "explicit-t2-overlap"}))
                except websockets.exceptions.ConnectionClosed:
                    overlap_send_t = None
                except BaseException:
                    overlap_send_t = None
                    raise

            overlap_task: asyncio.Task | None = None

            async def _sender():
                nonlocal chunks_dropped, explicit1_send_t, acoustic2_inject_t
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

                    # Wait for Turn-1 TTS audio >= bargein_trigger_bytes
                    wait1_deadline = time.perf_counter() + 10.0
                    while not bargein1_ready.is_set() and not recv_done.is_set() and time.perf_counter() < wait1_deadline:
                        if not await _send_chunk(zero_chunk):
                            return
                    if recv_done.is_set():
                        return

                    # Phase 2: Explicit JSON bargein first, then immediately speak Turn 2
                    explicit1_send_t = time.perf_counter()
                    try:
                        await ws.send(json.dumps({"type": "bargein", "id": "explicit-t1"}))
                    except websockets.exceptions.ConnectionClosed:
                        explicit1_send_t = None
                        return
                    except BaseException:
                        explicit1_send_t = None
                        raise
                    # Wait briefly (up to 500 ms) for explicit-t1 ack while keeping mic cadence
                    ack_deadline = time.perf_counter() + 0.5
                    while not explicit1_acked.is_set() and not recv_done.is_set() and time.perf_counter() < ack_deadline:
                        if not await _send_chunk(zero_chunk):
                            return
                    if recv_done.is_set():
                        return

                    if not await _stream_pcm(t2_pcm):
                        return

                    # Wait for Turn-2 TTS audio >= bargein_trigger_bytes
                    wait2_deadline = time.perf_counter() + 10.0
                    while not bargein2_ready.is_set() and not recv_done.is_set() and time.perf_counter() < wait2_deadline:
                        if not await _send_chunk(zero_chunk):
                            return
                    if recv_done.is_set():
                        return

                    # Phase 3: Acoustic barge-in first (Turn 3 speech during Turn-2 TTS),
                    # with redundant explicit JSON bargein fired 40 ms after acoustic interrupted
                    acoustic2_inject_t = time.perf_counter()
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
                nonlocal t1_stt_final_t, t1_first_audio_t, explicit1_ack_t
                nonlocal t2_stt_final_t, t2_first_audio_t, acoustic2_ack_t, overlap_ack_t
                nonlocal t3_stt_final_t, t3_first_audio_t, t3_last_audio_t
                nonlocal t1_audio_bytes, t1_audio_frames, t1_tts_start_count, t1_post_interrupted_audio_frames
                nonlocal t2_audio_bytes, t2_audio_frames, t2_tts_start_count, t2_post_interrupted_audio_frames
                nonlocal t3_audio_bytes, t3_audio_frames, t3_tts_start_count
                nonlocal post_t3_interrupted_msgs, overlap_task

                deadline = time.perf_counter() + 50.0
                recv_exc = False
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
                                interrupted_msgs.append(msg)
                                if msg.get("id") == "explicit-t1" and explicit1_send_t is not None and explicit1_ack_t is None:
                                    explicit1_ack_t = now
                                    explicit1_acked.set()
                                elif (
                                    msg.get("source") == "acoustic"
                                    and acoustic2_inject_t is not None
                                    and acoustic2_ack_t is None
                                    and t2_stt_final_t is not None
                                ):
                                    acoustic2_ack_t = now
                                    acoustic2_acked.set()
                                    # Schedule redundant explicit JSON bargein while user is still speaking Turn 3
                                    overlap_task = asyncio.create_task(_send_overlap_once())
                                elif msg.get("id") == "explicit-t2-overlap" and overlap_send_t is not None and overlap_ack_t is None:
                                    overlap_ack_t = now
                                elif t3_stt_final_t is not None:
                                    post_t3_interrupted_msgs += 1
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
                                if explicit1_ack_t is not None:
                                    t1_post_interrupted_audio_frames += 1
                                if t1_audio_bytes >= bargein_trigger_bytes and not bargein1_ready.is_set():
                                    bargein1_ready.set()
                            elif t3_stt_final_t is None:
                                if t2_first_audio_t is None:
                                    t2_first_audio_t = now
                                t2_audio_bytes += len(raw_bytes)
                                t2_audio_frames += 1
                                if acoustic2_ack_t is not None:
                                    t2_post_interrupted_audio_frames += 1
                                if t2_audio_bytes >= bargein_trigger_bytes and not bargein2_ready.is_set():
                                    bargein2_ready.set()
                            else:
                                if t3_first_audio_t is None:
                                    t3_first_audio_t = now
                                t3_last_audio_t = now
                                t3_audio_bytes += len(raw_bytes)
                                t3_audio_frames += 1
                except BaseException:
                    recv_exc = True
                    raise
                finally:
                    recv_done.set()
                    if overlap_task is not None:
                        if not overlap_task.done():
                            overlap_task.cancel()
                        results = await asyncio.gather(overlap_task, return_exceptions=True)
                        if not recv_exc and results:
                            err = results[0]
                            if isinstance(err, BaseException) and not isinstance(
                                err, (asyncio.CancelledError, websockets.exceptions.ConnectionClosed)
                            ):
                                raise err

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
    explicit1_rtt_ms = (
        round(max(0.0, (explicit1_ack_t - explicit1_send_t) * 1000.0), 2)
        if explicit1_send_t is not None and explicit1_ack_t is not None
        else None
    )
    t2_stt_to_audio_ms = (
        round(max(0.0, (t2_first_audio_t - t2_stt_final_t) * 1000.0), 2)
        if t2_stt_final_t is not None and t2_first_audio_t is not None
        else None
    )
    acoustic2_to_interrupted_ms = (
        round(max(0.0, (acoustic2_ack_t - acoustic2_inject_t) * 1000.0), 2)
        if acoustic2_inject_t is not None and acoustic2_ack_t is not None
        else None
    )
    overlap_rtt_ms = (
        round(max(0.0, (overlap_ack_t - overlap_send_t) * 1000.0), 2)
        if overlap_send_t is not None and overlap_ack_t is not None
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

    expected_interrupted = [
        {"type": "interrupted", "id": "explicit-t1"},
        {"type": "interrupted", "source": "acoustic"},
        {"type": "interrupted", "id": "explicit-t2-overlap"},
    ]

    passed = (
        len(stt_final_texts) == 3
        and t1_audio_bytes > 0
        and t1_tts_start_count >= 1
        and explicit1_rtt_ms is not None
        and explicit1_rtt_ms < 250.0
        and t1_post_interrupted_audio_frames == 0
        and t2_audio_bytes > 0
        and t2_tts_start_count >= 1
        and t2_stt_to_audio_ms is not None
        and t2_stt_to_audio_ms < 1000.0
        and acoustic2_to_interrupted_ms is not None
        and acoustic2_to_interrupted_ms < 1000.0
        and t2_post_interrupted_audio_frames == 0
        and overlap_rtt_ms is not None
        and overlap_rtt_ms < 250.0
        and interrupted_msgs == expected_interrupted
        and ab_triggers == 1
        and t3_audio_bytes > 0
        and t3_tts_start_count >= 1
        and t3_stt_to_audio_ms is not None
        and t3_stt_to_audio_ms < 1000.0
        and post_t3_interrupted_msgs == 0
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
        "stt_final_count": len(stt_final_texts),
        "stt_final_texts": stt_final_texts,
        "interrupted_ws_sequence": interrupted_msgs,
        "turn1_explicit_bargein": {
            "transcript": stt_final_texts[0] if len(stt_final_texts) >= 1 else "",
            "stt_final_to_first_ws_audio_ms": t1_stt_to_audio_ms,
            "audio_bytes": t1_audio_bytes,
            "audio_frames": t1_audio_frames,
            "tts_start_count": t1_tts_start_count,
            "explicit_bargein_rtt_ms": explicit1_rtt_ms,
            "post_interrupted_audio_frames": t1_post_interrupted_audio_frames,
        },
        "turn2_acoustic_plus_overlap_explicit": {
            "transcript": stt_final_texts[1] if len(stt_final_texts) >= 2 else "",
            "stt_final_to_first_ws_audio_ms": t2_stt_to_audio_ms,
            "audio_bytes": t2_audio_bytes,
            "audio_frames": t2_audio_frames,
            "tts_start_count": t2_tts_start_count,
            "acoustic_inject_to_interrupted_ms": acoustic2_to_interrupted_ms,
            "overlap_explicit_rtt_ms": overlap_rtt_ms,
            "post_interrupted_audio_frames": t2_post_interrupted_audio_frames,
        },
        "turn3_clean_recovery": {
            "transcript": stt_final_texts[2] if len(stt_final_texts) >= 3 else "",
            "stt_final_to_first_ws_audio_ms": t3_stt_to_audio_ms,
            "audio_bytes": t3_audio_bytes,
            "audio_frames": t3_audio_frames,
            "audio_secs": round(t3_audio_bytes / float(wire_sr * 2), 2),
            "tts_start_count": t3_tts_start_count,
            "post_t3_interrupted_ws_msgs": post_t3_interrupted_msgs,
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
            "hands_free_16k_reverb_hybrid_bargein": await run_hybrid_bargein_profile(
                name="hands_free_16k_reverb_hybrid_bargein",
                clip1_path=clip1,
                clip2_path=clip2,
                wire_sr=16000,
                one_way_ms=0.0,
                jitter_ms=0.0,
                loss_pct=0.0,
                bargein_after_ms=300.0,
                overlap_delay_ms=40.0,
                seed=193,
                echo_db=-12.0,
                echo_delay_ms=40.0,
                rt60_ms=400.0,
            ),
            "hands_free_3g_8k_reverb_hybrid_bargein": await run_hybrid_bargein_profile(
                name="hands_free_3g_8k_reverb_hybrid_bargein",
                clip1_path=clip1,
                clip2_path=clip2,
                wire_sr=8000,
                one_way_ms=90.0,
                jitter_ms=30.0,
                loss_pct=5.0,
                bargein_after_ms=300.0,
                overlap_delay_ms=40.0,
                seed=193,
                echo_db=-12.0,
                echo_delay_ms=40.0,
                rt60_ms=400.0,
            ),
        }

    raw_results = asyncio.run(_run_all())
    results = {
        k: (dict(v) if isinstance(v, Mapping) else v)
        for k, v in (raw_results.items() if isinstance(raw_results, Mapping) else ())
    }
    all_passed = bool(results) and all(
        isinstance(r, Mapping) and r.get("passed") is True for r in results.values()
    )
    out = {
        "probe": "pipecat_ws_hybrid_bargein",
        "scope_honesty": (
            "Loopback 127.0.0.1 WebSocket with real local CPU models (Silero VAD, "
            "faster-whisper tiny.en, llama.cpp Qwen2.5-0.5B, Piper en_US-lessac-low); "
            "3G network RTT/jitter/loss and reverberant room echo coupling simulated client-side."
        ),
        "all_passed": all_passed,
        "preload_ms": preload_ms,
        "profiles": results,
    }
    out_path = ROOT / "probe-results" / "pipecat_ws_hybrid_bargein_probe.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(out, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(json.dumps(out, indent=2, allow_nan=False))
    return 0 if all_passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
