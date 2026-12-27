"""Real-audio loopback WebSocket probe for hands-free whisper_loop mode parity.

Verifies end-to-end on a live ws_server.py instance with mode="whisper_loop",
use_real_local=True, and hands_free=True (HANDS_FREE_ECHO_DEFAULTS: MDF EchoCancelIn,
VS_VAD_STOP_SECS=0.3, BotSpeechMonitor, AcousticBargeIn, SpeakStateBridge, real local CPU
Silero VAD + faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper en_US-lessac-low):

  1. Initial WS JSON announcement is {"type": "pipeline.mode", "mode": "whisper_loop"}
     (and never "pipecat") on both the WS wire and server-side SpeakStateBridge emit.
  2. Turn 1 speech streams through EchoCancelIn -> Silero VAD -> FasterWhisperSTT ->
     LocalLLM -> PiperTTS -> wire with sub-1s stt_final -> first_ws_audio latency.
  3. Mid-Turn-1 TTS (after >= 300 ms of Turn-1 audio on wire), user speaks Turn 2
     acoustically into the reverberant echo-coupled mic with NO explicit client JSON
     bargein -> server emits {"type": "interrupted", "source": "acoustic"} within < 400 ms
     with 0 post-interrupted Turn-1 audio frames.
  4. Turn 2 ("What is the weather like in Lagos?") transcribes cleanly and streams full
     TTS audio over WS with sub-1s stt_final -> first_ws_audio latency and 0 post-Turn-2
     false acoustic barge-ins under -12 dB / 40 ms / RT60=400 ms RIR echo coupling.

Runs two profiles:
  - whisper_loop_hf_16k_reverb: 16 kHz wideband wire, 0 ms RTT, 0% drop, -12 dB / 40 ms / RT60=400 ms
  - whisper_loop_hf_3g_8k_reverb: 8 kHz phone-width wire, simulated 3G uplink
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
from loop_profile import setting  # noqa: E402
from ws_server import RESAMPLER_BACKEND, build_ws_worker, resample_pcm16_mono  # noqa: E402



def _stt_model_name() -> str:
    """Whisper model the loop actually loads (profile or env), for honest reporting."""
    return setting("VS_WHISPER_MODEL").strip() or "tiny.en"

def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _validate_pos_int(name: str, value: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ValueError(f"{name} must be a positive int, got {value!r}")
    return value


def _validate_seed(seed: int) -> int:
    if isinstance(seed, bool) or not isinstance(seed, int) or seed < 0:
        raise ValueError(f"seed must be a non-negative int, got {seed!r}")
    return seed


def _validate_finite(name: str, value: float, *, min_val: float | None = None, max_val: float | None = None) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be finite, got {value!r}")
    try:
        f = float(value)
    except OverflowError as exc:
        raise ValueError(f"{name} must be finite, got {value!r}") from exc
    if not math.isfinite(f):
        raise ValueError(f"{name} must be finite, got {value!r}")
    if min_val is not None and f < min_val:
        raise ValueError(f"{name} must be >= {min_val}, got {value!r}")
    if max_val is not None and f > max_val:
        raise ValueError(f"{name} must be <= {max_val}, got {value!r}")
    return f


def _load_slice_at_sr(path: Path, target_sr: int, start_secs: float, end_secs: float) -> bytes:
    _validate_pos_int("target_sr", target_sr)
    start_s = _validate_finite("start_secs", start_secs, min_val=0.0)
    end_s = _validate_finite("end_secs", end_secs, min_val=0.0)
    if end_s <= start_s:
        raise ValueError(f"end_secs ({end_s}) must be > start_secs ({start_s})")
    raw = path.read_bytes()
    if len(raw) % 2:
        raw = raw[:-1]
    src_sr = 24000
    start_samples = start_s * src_sr
    end_samples = end_s * src_sr
    if not (math.isfinite(start_samples) and math.isfinite(end_samples)):
        raise ValueError(f"slice bounds overflowed sample index: [{start_s}s..{end_s}s]")
    b0 = int(start_samples) * 2
    b1 = int(end_samples) * 2
    sl = raw[b0:b1]
    if len(sl) < 2:
        raise ValueError(f"empty PCM slice [{start_s}s..{end_s}s] from {path}")
    return resample_pcm16_mono(sl, src_sr, target_sr) if target_sr != src_sr else sl


def _silence(sr: int, secs: float) -> bytes:
    _validate_pos_int("sr", sr)
    s = _validate_finite("secs", secs, min_val=0.0)
    n_samples = sr * s
    if not math.isfinite(n_samples):
        raise ValueError(f"silence duration overflowed sample count: sr={sr!r}, secs={secs!r}")
    return bytes(int(n_samples) * 2)


def _find_processor(pipeline, cls_name: str):
    for p in getattr(pipeline, "_processors", []):
        if type(p).__name__ == cls_name:
            return p
    return None


class _StreamingEchoPath:
    """Deterministic streaming reverberant room echo simulator (delay + exponential RIR)."""

    def __init__(self, sr: int, echo_db: float, delay_ms: float, rt60_ms: float, seed: int = 194):
        _validate_pos_int("sr", sr)
        _validate_finite("echo_db", echo_db)
        _validate_finite("delay_ms", delay_ms, min_val=0.0)
        _validate_finite("rt60_ms", rt60_ms, min_val=0.0)
        _validate_seed(seed)
        self.sr = sr
        try:
            self.gain = 10.0 ** (float(echo_db) / 20.0)
        except OverflowError as exc:
            raise ValueError(f"echo_db out of finite gain range, got {echo_db!r}") from exc
        if not math.isfinite(self.gain):
            raise ValueError(f"echo_db out of finite gain range, got {echo_db!r}")
        delay_f = sr * (delay_ms / 1000.0)
        if not math.isfinite(delay_f):
            raise ValueError(f"delay_ms overflowed sample count: sr={sr!r}, delay_ms={delay_ms!r}")
        self.delay_samples = max(0, int(round(delay_f)))
        self._delay_buf: collections.deque[float] = collections.deque(
            [0.0] * self.delay_samples, maxlen=max(1, self.delay_samples)
        )
        if rt60_ms > 0.0:
            rir_f = sr * (rt60_ms / 1000.0)
            if not math.isfinite(rir_f):
                raise ValueError(f"rt60_ms overflowed sample count: sr={sr!r}, rt60_ms={rt60_ms!r}")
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
        arr = np.asarray(speaker_chunk)
        if arr.ndim != 1:
            raise ValueError(f"speaker_chunk must be 1-D, got {arr.ndim}-D")
        if arr.dtype == np.bool_:
            raise ValueError("speaker_chunk must be numeric, not bool")
        if len(arr) == 0:
            return np.zeros(0, dtype=np.float32)
        try:
            arr_f = arr.astype(np.float32, copy=False)
        except (TypeError, ValueError) as exc:
            raise ValueError("speaker_chunk must be numeric") from exc
        if not np.all(np.isfinite(arr_f)):
            raise ValueError("speaker_chunk must contain only finite samples")
        delayed = np.empty(len(arr_f), dtype=np.float32)
        if self.delay_samples > 0:
            for i, s in enumerate(arr_f):
                self._delay_buf.append(float(s))
                delayed[i] = self._delay_buf.popleft()
        else:
            delayed[:] = arr_f

        if len(self.rir) == 1:
            return (delayed * (self.gain * float(self.rir[0]))).astype(np.float32)

        x = np.concatenate([self._hist, delayed])
        y = np.convolve(x, self.rir, mode="valid")
        self._hist = x[-(len(self.rir) - 1) :].copy()
        return (y * self.gain).astype(np.float32)


async def run_whisper_loop_hf_profile(
    name: str,
    clip1_path: Path,
    clip2_path: Path,
    wire_sr: int,
    one_way_ms: float,
    jitter_ms: float,
    loss_pct: float,
    bargein_after_ms: float = 300.0,
    seed: int = 194,
    echo_db: float = -12.0,
    echo_delay_ms: float = 40.0,
    rt60_ms: float = 400.0,
) -> dict:
    if not isinstance(name, str) or not name.strip() or any(ord(ch) < 32 or ord(ch) == 127 for ch in name):
        raise ValueError(f"name must be a non-empty string without control characters, got {name!r}")
    _validate_pos_int("wire_sr", wire_sr)
    if wire_sr < 50 or wire_sr > sys.maxsize:
        raise ValueError(f"wire_sr must be in [50, sys.maxsize] Hz for 20 ms framing, got {wire_sr!r}")
    _validate_finite("one_way_ms", one_way_ms, min_val=0.0)
    _validate_finite("jitter_ms", jitter_ms, min_val=0.0)
    _validate_finite("loss_pct", loss_pct, min_val=0.0, max_val=100.0)
    _validate_finite("bargein_after_ms", bargein_after_ms, min_val=0.0)
    _validate_seed(seed)
    _validate_finite("echo_db", echo_db)
    _validate_finite("echo_delay_ms", echo_delay_ms, min_val=0.0)
    _validate_finite("rt60_ms", rt60_ms, min_val=0.0)
    chunk_samples_f = wire_sr * 0.020
    bargein_trigger_f = wire_sr * 2 * (bargein_after_ms / 1000.0)
    if not math.isfinite(chunk_samples_f) or not math.isfinite(bargein_trigger_f):
        raise ValueError(f"wire_sr={wire_sr!r} / bargein_after_ms={bargein_after_ms!r} overflows framing bounds")
    rng = random.Random(seed)
    # Turn-1 cut point. Default 2.15 s sits on the final /z/ decay of "Americans" (cycle 786:
    # 2.10 s loses the plural offline for base.en at 8k and 16k); VS_HF_T1_END_SECS overrides for A/B runs.
    t1_end = float(os.environ.get("VS_HF_T1_END_SECS", "") or 2.15)
    if not (1.0 <= t1_end <= 2.5):
        raise ValueError(f"VS_HF_T1_END_SECS must be in [1.0, 2.5], got {t1_end!r}")
    t1_pcm = _load_slice_at_sr(clip1_path, wire_sr, start_secs=0.0, end_secs=t1_end) + _silence(wire_sr, 1.0)
    t2_pcm = _load_slice_at_sr(clip2_path, wire_sr, start_secs=0.32, end_secs=2.40) + _silence(wire_sr, 1.0)

    chunk_samples = int(chunk_samples_f)
    chunk_bytes = chunk_samples * 2
    bargein_trigger_bytes = int(bargein_trigger_f)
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
            mode="whisper_loop",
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
    ab_proc = _find_processor(pipeline, "AcousticBargeIn")
    ec_proc = _find_processor(pipeline, "EchoCancelIn")
    near_windows: list[list[float]] = []
    if ec_proc is not None and hasattr(ec_proc, "erle_near_windows"):
        ec_proc.erle_near_windows = near_windows

    ready = asyncio.Event()

    @transport.event_handler("on_websocket_ready")
    async def _on_ready(_transport):
        ready.set()

    runner = WorkerRunner(handle_sigint=False)
    await runner.add_workers(worker)
    server_task = asyncio.create_task(runner.run())

    bargein_ready = asyncio.Event()
    stream_done = asyncio.Event()
    recv_done = asyncio.Event()

    first_ws_json: dict | None = None
    ws_pipeline_modes: list[str] = []

    t1_stt_final_t: float | None = None
    t1_first_audio_t: float | None = None
    t1_audio_bytes = 0
    t1_audio_frames = 0
    t1_tts_start_count = 0
    t1_post_interrupted_audio_frames = 0

    acoustic_inject_t: float | None = None
    acoustic_ack_t: float | None = None

    t2_stt_final_t: float | None = None
    t2_stt_text = ""
    t2_first_audio_t: float | None = None
    t2_last_audio_t: float | None = None
    t2_audio_bytes = 0
    t2_audio_frames = 0
    t2_tts_start_count = 0

    interrupted_msgs: list[dict] = []
    post_t2_interrupted_msgs = 0
    post_t2_interrupt_trace: list[dict] = []
    post_t2_stt_finals: list[str] = []

    chunks_dropped = 0
    seq_ctr = [-1]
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
                nonlocal chunks_dropped, acoustic_inject_t
                t0 = time.perf_counter()
                idx = 0
                first_sent = False
                zero_chunk = bytes(chunk_bytes)

                async def _send_chunk(raw_chunk: bytes) -> bool:
                    nonlocal idx, first_sent, chunks_dropped
                    if recv_done.is_set():
                        return False
                    target = t0 + idx * 0.020
                    idx += 1
                    if jitter_ms > 0:
                        target += rng.uniform(-jitter_ms, jitter_ms) / 1000.0
                    dt = target - time.perf_counter()
                    if dt > 0:
                        await asyncio.sleep(dt)
                    _near = np.frombuffer(raw_chunk, dtype=np.int16).astype(np.float64)
                    _now = time.perf_counter()
                    if _near.size and float(np.sqrt(np.mean(_near * _near))) > 100.0:
                        if near_windows and near_windows[-1][1] == float("inf"):
                            pass
                        else:
                            near_windows.append([_now, float("inf")])
                    elif near_windows and near_windows[-1][1] == float("inf"):
                        near_windows[-1][1] = _now
                    # Speaker playback and room echo occur locally even when the uplink packet is dropped
                    mixed_chunk = _mix_echo(raw_chunk)
                    seq_ctr[0] += 1
                    if loss_pct > 0.0 and rng.random() < (loss_pct / 100.0):
                        chunks_dropped += 1
                        if _loss_mode() != "zero":
                            return True
                        # cycle 792 A/B: model receiver PLC/jitter buffer keeping the sample timeline (zero-fill)
                        mixed_chunk = bytes(len(mixed_chunk))
                    if one_way_ms > 0 and not first_sent:
                        first_sent = True
                        await asyncio.sleep(one_way_ms / 1000.0)
                    if _wire_seq_on():
                        # cycle 795: sequence header so the server zero-fills drops (seq counts dropped chunks too)
                        mixed_chunk = (seq_ctr[0] & 0xFFFFFFFF).to_bytes(4, "little") + mixed_chunk
                    try:
                        await ws.send(mixed_chunk)
                        return True
                    except websockets.exceptions.ConnectionClosed:
                        return False

                async def _stream_pcm(pcm: bytes) -> bool:
                    for off in range(0, len(pcm), chunk_bytes):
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
                    wait_deadline = time.perf_counter() + 10.0
                    while not bargein_ready.is_set() and not recv_done.is_set() and time.perf_counter() < wait_deadline:
                        if not await _send_chunk(zero_chunk):
                            return
                    if recv_done.is_set():
                        return

                    # Phase 2: Hands-free acoustic barge-in (Turn 2 speech during Turn-1 TTS; NO explicit JSON bargein)
                    acoustic_inject_t = time.perf_counter()
                    if not await _stream_pcm(t2_pcm):
                        return
                finally:
                    stream_done.set()

                # Phase 3: Keep streaming echo-coupled mic until Turn-2 TTS completes
                while not recv_done.is_set():
                    if not await _send_chunk(zero_chunk):
                        break

            async def _receiver():
                nonlocal first_ws_json
                nonlocal t1_stt_final_t, t1_first_audio_t, t1_audio_bytes, t1_audio_frames
                nonlocal t1_tts_start_count, t1_post_interrupted_audio_frames
                nonlocal acoustic_ack_t
                nonlocal t2_stt_final_t, t2_stt_text, t2_first_audio_t, t2_last_audio_t
                nonlocal t2_audio_bytes, t2_audio_frames, t2_tts_start_count
                nonlocal post_t2_interrupted_msgs

                deadline = time.perf_counter() + 40.0
                try:
                    while time.perf_counter() < deadline:
                        try:
                            raw = await asyncio.wait_for(ws.recv(), timeout=0.35)
                        except asyncio.TimeoutError:
                            if stream_done.is_set() and t2_first_audio_t is not None and t2_last_audio_t is not None:
                                if (time.perf_counter() - t2_last_audio_t) >= 0.9:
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
                            if first_ws_json is None:
                                first_ws_json = msg
                            mtype = msg.get("type")
                            if mtype == "pipeline.mode":
                                ws_pipeline_modes.append(str(msg.get("mode", "")))
                            elif mtype == "stt.final":
                                text = str(msg.get("text", "")).strip()
                                stt_final_texts.append(text)
                                if t1_stt_final_t is None and acoustic_inject_t is None:
                                    t1_stt_final_t = now
                                elif acoustic_inject_t is not None and t2_stt_final_t is None:
                                    t2_stt_final_t = now
                                    t2_stt_text = text
                                elif t2_stt_final_t is not None:
                                    post_t2_stt_finals.append(text)
                            elif mtype == "tts.start":
                                if t2_stt_final_t is None:
                                    t1_tts_start_count += 1
                                else:
                                    t2_tts_start_count += 1
                            elif mtype == "interrupted":
                                interrupted_msgs.append(msg)
                                if acoustic_inject_t is not None and acoustic_ack_t is None and msg.get("source") == "acoustic":
                                    acoustic_ack_t = now
                                elif t2_stt_final_t is not None:
                                    post_t2_interrupted_msgs += 1
                                    post_t2_interrupt_trace.append({
                                        "ms_after_t2_stt_final": round((now - t2_stt_final_t) * 1000.0, 1),
                                        "ms_after_t2_first_audio": (
                                            round((now - t2_first_audio_t) * 1000.0, 1)
                                            if t2_first_audio_t is not None else None
                                        ),
                                        "t2_audio_secs_received": round(t2_audio_bytes / float(wire_sr * 2), 3),
                                        "source": msg.get("source"),
                                    })
                        elif isinstance(raw, (bytes, bytearray, memoryview)):
                            try:
                                raw_bytes = memoryview(raw).cast("B")
                            except (BufferError, TypeError, ValueError):
                                continue
                            raw_len = len(raw_bytes)
                            raw_even = raw_bytes[:-1] if (raw_len % 2) else raw_bytes
                            pcm_f = np.frombuffer(raw_even, dtype=np.int16).astype(np.float32)
                            echo_pending.extend(pcm_f.tolist())
                            if acoustic_ack_t is None and t2_stt_final_t is None:
                                if t1_first_audio_t is None:
                                    t1_first_audio_t = now
                                t1_audio_bytes += raw_len
                                t1_audio_frames += 1
                                if t1_audio_bytes >= bargein_trigger_bytes:
                                    bargein_ready.set()
                            elif t2_stt_final_t is None:
                                t1_post_interrupted_audio_frames += 1
                            else:
                                if t2_first_audio_t is None:
                                    t2_first_audio_t = now
                                t2_last_audio_t = now
                                t2_audio_bytes += raw_len
                                t2_audio_frames += 1
                finally:
                    recv_done.set()

            sender_task = asyncio.create_task(_sender())
            recv_task = asyncio.create_task(_receiver())
            try:
                done, pending = await asyncio.wait(
                    {sender_task, recv_task}, return_when=asyncio.FIRST_EXCEPTION
                )
                for task in done:
                    if not task.cancelled() and task.exception() is not None:
                        for p in pending:
                            p.cancel()
                        if pending:
                            await asyncio.gather(*pending, return_exceptions=True)
                        raise task.exception()
                if pending:
                    await asyncio.gather(*pending)
            finally:
                for task in (sender_task, recv_task):
                    if not task.done():
                        task.cancel()
                await asyncio.gather(sender_task, recv_task, return_exceptions=True)
    finally:
        try:
            await worker.queue_frame(EndFrame())
        except BaseException:
            pass
        try:
            await asyncio.wait_for(server_task, timeout=5.0)
        except BaseException:
            server_task.cancel()
            await asyncio.gather(server_task, return_exceptions=True)

    event_types: dict[str, int] = {}
    emitted_modes: list[str] = []
    for _, ev in events:
        t = str(ev.get("type", "unknown"))
        event_types[t] = event_types.get(t, 0) + 1
        if t == "pipeline.mode":
            emitted_modes.append(str(ev.get("mode", "")))

    t1_stt_to_audio_ms = (
        round(max(0.0, (t1_first_audio_t - t1_stt_final_t) * 1000.0), 2)
        if (t1_stt_final_t is not None and t1_first_audio_t is not None)
        else None
    )
    acoustic_to_interrupted_ms = (
        round(max(0.0, (acoustic_ack_t - acoustic_inject_t) * 1000.0), 2)
        if (acoustic_inject_t is not None and acoustic_ack_t is not None)
        else None
    )
    t2_stt_to_audio_ms = (
        round(max(0.0, (t2_first_audio_t - t2_stt_final_t) * 1000.0), 2)
        if (t2_stt_final_t is not None and t2_first_audio_t is not None)
        else None
    )

    ab_triggers = int(getattr(ab_proc, "bargeins", 0)) if ab_proc is not None else 0
    ab_fast_dt = int(getattr(ab_proc, "fast_dt_bargeins", 0)) if ab_proc is not None else 0
    llm_cancelled = int(getattr(llm_proc, "cancelled", 0)) if llm_proc is not None else 0
    dt_trace_summary = None
    _tr = getattr(ab_proc, "dt_trace", None) if ab_proc is not None else None
    if isinstance(_tr, list) and acoustic_inject_t is not None:
        # cycle 798: fast-dt frames between acoustic injection and the client's interrupted ack
        _end = acoustic_ack_t if acoustic_ack_t is not None else float("inf")
        _win = [x for x in _tr if acoustic_inject_t <= x[0] <= _end]
        _minr = float(getattr(ab_proc, "fast_dt_min_rms", 0.0))
        _first_hit = next((x for x in _win if x[1] >= _minr), None)
        _first_meta = next((x for x in _win if x[1] >= 0.0), None)
        dt_trace_summary = {
            "fast_dt_frames": int(getattr(ab_proc, "fast_dt_frames", 0)),
            "fast_dt_min_rms": _minr,
            "frames_inject_to_ack": len(_win),
            "frames_with_dt_rms": sum(1 for x in _win if x[1] >= 0.0),
            "frames_over_min": sum(1 for x in _win if x[1] >= _minr),
            "first_dt_rms_ms": None if _first_meta is None else round((_first_meta[0] - acoustic_inject_t) * 1000.0, 1),
            "first_over_min_ms": None if _first_hit is None else round((_first_hit[0] - acoustic_inject_t) * 1000.0, 1),
            "first_frame_ms": None if not _win else round((_win[0][0] - acoustic_inject_t) * 1000.0, 1),
            "dt_rms_first12": [round(x[1]) for x in _win[:12]],
        }
    tts_stale_dropped = int(getattr(tts_proc, "stale_dropped", 0)) if tts_proc is not None else 0

    t2_text = t2_stt_text

    passed = (
        first_ws_json == {"type": "pipeline.mode", "mode": "whisper_loop"}
        and ws_pipeline_modes == ["whisper_loop"]
        and emitted_modes == ["whisper_loop"]
        and len(stt_final_texts) == 2
        and t1_audio_bytes >= bargein_trigger_bytes
        and t1_stt_to_audio_ms is not None
        and t1_stt_to_audio_ms < 1000.0
        and interrupted_msgs == [{"type": "interrupted", "source": "acoustic"}]
        and acoustic_to_interrupted_ms is not None
        and acoustic_to_interrupted_ms < 400.0
        and t1_post_interrupted_audio_frames == 0
        and "lagos" in t2_text.lower()
        and t2_stt_to_audio_ms is not None
        and t2_stt_to_audio_ms < 1000.0
        and t2_audio_bytes > 0
        and post_t2_interrupted_msgs == 0
        and ab_triggers == 1
    )

    return {
        "profile": name,
        "mode": "whisper_loop",
        "hands_free": True,
        "explicit_bargein_sent": False,
        "resampler_backend": RESAMPLER_BACKEND,
        "wire_sample_rate": wire_sr,
        "network": {
            "one_way_ms": one_way_ms,
            "jitter_ms": jitter_ms,
            "loss_pct": loss_pct,
            "loss_mode": _loss_mode(),
            "wire_seq": _wire_seq_on(),
            "chunks_dropped": chunks_dropped,
        },
        "echo_sim": {
            "echo_db": echo_db,
            "delay_ms": echo_delay_ms,
            "rt60_ms": rt60_ms,
            "echo_chunks_mixed": echo_chunks_mixed,
            "aec": ec_proc.erle_stats() if ec_proc is not None and hasattr(ec_proc, "erle_stats") else None,
        },
        "pipeline_mode_announcement": {
            "first_ws_json": first_ws_json,
            "ws_pipeline_modes": ws_pipeline_modes,
            "emitted_modes": emitted_modes,
        },
        "stt_final_count": len(stt_final_texts),
        "interrupted_ws_msgs": interrupted_msgs,
        "turn1": {
            "transcript": stt_final_texts[0] if len(stt_final_texts) >= 1 else "",
            "stt_final_to_first_ws_audio_ms": t1_stt_to_audio_ms,
            "audio_bytes": t1_audio_bytes,
            "audio_frames": t1_audio_frames,
            "tts_start_count": t1_tts_start_count,
            "acoustic_inject_to_interrupted_ms": acoustic_to_interrupted_ms,
            "post_interrupted_audio_frames": t1_post_interrupted_audio_frames,
        },
        "turn2_recovery": {
            "transcript": t2_text,
            "stt_final_to_first_ws_audio_ms": t2_stt_to_audio_ms,
            "audio_bytes": t2_audio_bytes,
            "audio_frames": t2_audio_frames,
            "audio_secs": round(t2_audio_bytes / float(wire_sr * 2), 2),
            "tts_start_count": t2_tts_start_count,
            "post_t2_interrupted_ws_msgs": post_t2_interrupted_msgs,
            "post_t2_interrupt_trace": post_t2_interrupt_trace,
            "post_t2_stt_finals": post_t2_stt_finals,
        },
        "acoustic_bargein_triggers": ab_triggers,
        "acoustic_bargein_fast_dt": ab_fast_dt,
        "acoustic_dt_trace": dt_trace_summary,
        "llm_cancelled": llm_cancelled,
        "tts_stale_dropped": tts_stale_dropped,
        "speak_state_event_counts": dict(event_types),
        "ws_json_msg_count": len(ws_json_msgs),
        "passed": passed,
    }


def _wire_seq_on() -> bool:
    return os.environ.get("VS_WIRE_SEQ", "").strip() == "1"


def _loss_mode() -> str:
    m = os.environ.get("VS_HF_LOSS_MODE", "").strip().lower() or "drop"
    if m not in ("drop", "zero"):
        raise ValueError(f"VS_HF_LOSS_MODE must be drop|zero, got {m!r}")
    return m


def _env_float(name: str, default: float, lo: float, hi: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    v = float(raw)
    if not math.isfinite(v) or not lo <= v <= hi:
        raise ValueError(f"{name} must be in [{lo}, {hi}], got {raw!r}")
    return v


def _hf_seed_from_env() -> int:
    raw = os.environ.get("VS_HF_SEED", "").strip()
    if not raw:
        return 194
    return _validate_seed(int(raw))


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

    seed = _hf_seed_from_env()
    only = os.environ.get("VS_HF_ONLY", "").strip().lower()

    async def _run_all() -> dict:
        allp = {}
        if only in ("", "16k"):
            allp["whisper_loop_hf_16k_reverb"] = await run_whisper_loop_hf_profile(
                name="whisper_loop_hf_16k_reverb",
                clip1_path=clip1,
                clip2_path=clip2,
                wire_sr=16000,
                one_way_ms=0.0,
                jitter_ms=0.0,
                loss_pct=0.0,
                bargein_after_ms=300.0,
                seed=seed,
                echo_db=-12.0,
                echo_delay_ms=40.0,
                rt60_ms=400.0,
            )
        if only in ("", "3g"):
            allp["whisper_loop_hf_3g_8k_reverb"] = await run_whisper_loop_hf_profile(
                name="whisper_loop_hf_3g_8k_reverb",
                clip1_path=clip1,
                clip2_path=clip2,
                wire_sr=8000,
                one_way_ms=90.0,
                jitter_ms=_env_float("VS_HF_3G_JITTER_MS", 30.0, 0.0, 200.0),
                loss_pct=_env_float("VS_HF_3G_LOSS_PCT", 5.0, 0.0, 50.0),
                bargein_after_ms=300.0,
                seed=seed,
                echo_db=-12.0,
                echo_delay_ms=40.0,
                rt60_ms=400.0,
            )
        return allp

    results = asyncio.run(_run_all())
    all_passed = bool(
        isinstance(results, Mapping)
        and results
        and all(isinstance(r, Mapping) and r.get("passed") is True for r in results.values())
    )
    out = {
        "probe": "whisper_loop_ws_hands_free",
        "loop_profile": os.environ.get("VS_WHISPER_LOOP_PROFILE", "default"),
        "stt_model": _stt_model_name(),
        "seed": seed,
        "only": only or "all",
        "scope_honesty": (
            "Loopback 127.0.0.1 WebSocket in mode='whisper_loop' with hands_free=True and "
            f"real local CPU models (Silero VAD, faster-whisper {_stt_model_name()}, llama.cpp Qwen2.5-0.5B, "
            "Piper en_US-lessac-low); 3G network RTT/jitter/loss and reverberant room echo "
            "coupling simulated client-side."
        ),
        "all_passed": all_passed,
        "preload_ms": preload_ms,
        "profiles": {k: dict(v) if isinstance(v, Mapping) else v for k, v in results.items()} if isinstance(results, Mapping) else results,
    }
    out_path = ROOT / "probe-results" / "whisper_loop_ws_hands_free_probe.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    rendered = json.dumps(out, indent=2, allow_nan=False)
    out_path.write_text(rendered + "\n", encoding="utf-8")
    print(rendered)
    return 0 if all_passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
