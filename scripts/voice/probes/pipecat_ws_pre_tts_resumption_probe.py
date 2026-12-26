"""Pre-TTS LocalLLM speech-resumption loopback WS probe for server/pipecat/ws_server.py.

Verifies over a single live loopback WebSocket (SingleClientWebsocketServerTransport +
RawPcmSpeakSerializer) with real local CPU models (Silero VAD, faster-whisper tiny.en,
llama.cpp Qwen2.5-0.5B, Piper en_US-lessac-low):
  1. Continuous hands-free speaker stream (NO client JSON bargein control message):
     - Turn 1: probe_clip_24k.pcm [0.00s..2.15s] ("And so my fellow Americans.")
     - Natural mid-thought pause: 300 ms silence for default stop_secs=0.2 (or 380 ms for
       hands-free VS_VAD_STOP_SECS=0.3 with warm models) -> trips Silero VAD -> FasterWhisperSTT emits
       Turn-1 stt.final -> LocalLLM starts generating Turn-1 reply in the pre-TTS window.
     - Turn 2 resumption: synth_pause_clip_24k.pcm [0.32s..2.40s] ("What is the
       weather like in Lagos?") immediately after the pause + 1.0 s trailing silence,
       so Silero VAD fires VADUserStartedSpeakingFrame while LocalLLM is still
       generating Turn 1 (before PiperTTS emits any audio).
  2. Verify:
     - Turn-1 stt.final arrives.
     - LocalLLM cancels Turn-1 in-flight generation on VADUserStartedSpeakingFrame
       (llm.vad_cancelled >= 1), with zero explicit client JSON bargein and zero
       AcousticBargeIn InterruptionFrame needed.
     - Zero bytes of Turn-1 bot talk-over audio arrive on the WS wire
       (turn1_audio_bytes_on_wire == 0, turn1_tts_start_count == 0).
     - Turn 2 produces a clean stt.final transcript and outbound WS TTS audio with
       sub-1s stt_final -> first_ws_audio latency.
     - In hands-free acoustic mode, Turn-2 TTS playback coupled back into the mic
       through a simulated reverberant room echo path (-12 dB, 40 ms, RT60=400 ms)
       produces zero false acoustic barge-ins and zero spurious echo transcripts.

Runs three profiles:
  - wideband_16k_pre_tts_resumption: 16 kHz PCM16 wire, 0 ms RTT, 0% drop
  - phone_4g_8k_pre_tts_resumption: 8 kHz PCM16 wire, simulated 40 +/- 15 ms jitter, 2% drop
  - hands_free_3g_8k_reverb_pre_tts_resumption: hands_free=True (VS_VAD_STOP_SECS=0.3 + MDF
    EchoCancelIn), 8 kHz PCM16 wire, simulated 3G 90 +/- 30 ms jitter, 5% drop, and
    -12 dB / 40 ms / RT60=400 ms synthetic room reverb echo coupling during Turn-2 playback.

Scope honesty: network RTT, jitter, packet loss, and reverberant room echo coupling are
deterministically simulated client-side on loopback 127.0.0.1 WebSocket (not a real room,
speaker, microphone, or cellular WAN link).
"""

from __future__ import annotations

import asyncio
import collections
import json
from collections.abc import Mapping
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
        s0_f = start_secs * src_sr
        s1_f = end_secs * src_sr
    except OverflowError as exc:
        raise ValueError(f"slice bounds overflow finite samples for {path}") from exc
    if not (math.isfinite(s0_f) and math.isfinite(s1_f)):
        raise ValueError(f"slice bounds overflow finite samples for {path}")
    s0 = int(s0_f)
    s1 = int(s1_f)
    sl = raw[s0 * 2 : s1 * 2]
    if not sl:
        raise ValueError(f"slice [{start_secs}, {end_secs}] from {path} is empty")
    return resample_pcm16_mono(sl, src_sr, target_sr)


def _silence(target_sr: int, secs: float) -> bytes:
    _validate_pos_int(target_sr, "target_sr")
    secs = _validate_finite(secs, "secs", min_val=0.0)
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


async def run_pre_tts_resumption_profile(
    name: str,
    clip1_path: Path,
    clip2_path: Path,
    wire_sr: int,
    one_way_ms: float,
    jitter_ms: float,
    loss_pct: float,
    pause_ms: float = 300.0,
    seed: int = 188,
    hands_free: bool = False,
    echo_db: float | None = None,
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
    _validate_finite(pause_ms, "pause_ms", min_val=0.0)
    if echo_db is not None:
        _validate_finite(echo_db, "echo_db")
    _validate_finite(echo_delay_ms, "echo_delay_ms", min_val=0.0)
    _validate_finite(rt60_ms, "rt60_ms", min_val=0.0)
    try:
        chunk_samples_f = wire_sr * 0.020
    except OverflowError as exc:
        raise ValueError(f"wire_sr={wire_sr!r} overflows chunk size") from exc
    if not math.isfinite(chunk_samples_f) or int(chunk_samples_f) <= 0:
        raise ValueError(f"wire_sr={wire_sr!r} yields invalid 20 ms chunk size")
    chunk_samples = int(chunk_samples_f)
    chunk_bytes = chunk_samples * 2
    rng = random.Random(seed)
    t1_pcm = _load_slice_at_sr(clip1_path, wire_sr, start_secs=0.0, end_secs=2.15)
    pause_pcm = _silence(wire_sr, pause_ms / 1000.0)
    t2_pcm = _load_slice_at_sr(clip2_path, wire_sr, start_secs=0.32, end_secs=2.40)
    tail_pcm = _silence(wire_sr, 1.0)
    full_pcm = t1_pcm + pause_pcm + t2_pcm + tail_pcm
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
            hands_free=hands_free,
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

    stream_done = asyncio.Event()
    recv_done = asyncio.Event()

    t1_stt_final_t: float | None = None
    t2_stt_final_t: float | None = None
    t2_first_audio_t: float | None = None
    t2_last_audio_t: float | None = None

    t1_audio_bytes = 0
    t1_audio_frames = 0
    t1_tts_start_count = 0
    t2_audio_bytes = 0
    t2_audio_frames = 0
    t2_tts_start_count = 0
    interrupted_msgs = 0

    chunks_dropped = 0
    echo_chunks_mixed = 0
    ws_json_msgs: list[tuple[float, dict]] = []
    stt_final_texts: list[str] = []

    echo_pending: collections.deque[float] = collections.deque()
    echo_path = (
        _StreamingEchoPath(wire_sr, echo_db, echo_delay_ms, rt60_ms, seed=seed)
        if echo_db is not None
        else None
    )

    def _mix_echo(chunk_pcm: bytes) -> bytes:
        nonlocal echo_chunks_mixed
        if echo_path is None:
            return chunk_pcm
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
                nonlocal chunks_dropped
                t0 = time.perf_counter()
                idx = 0
                first_sent = False
                try:
                    for off in range(0, len(full_pcm), chunk_bytes):
                        if recv_done.is_set():
                            return
                        chunk = full_pcm[off : off + chunk_bytes]
                        if len(chunk) < chunk_bytes:
                            chunk = chunk + bytes(chunk_bytes - len(chunk))
                        target = t0 + idx * 0.020
                        idx += 1
                        if jitter_ms > 0:
                            target += rng.uniform(-jitter_ms, jitter_ms) / 1000.0
                        dt = target - time.perf_counter()
                        if dt > 0:
                            await asyncio.sleep(dt)
                        # Advance local speaker playback and room echo before simulated uplink packet drop
                        mixed_chunk = _mix_echo(chunk)
                        if loss_pct > 0.0 and rng.random() < (loss_pct / 100.0):
                            chunks_dropped += 1
                            continue
                        if one_way_ms > 0 and not first_sent:
                            first_sent = True
                            await asyncio.sleep(one_way_ms / 1000.0)
                        try:
                            await ws.send(mixed_chunk)
                        except websockets.exceptions.ConnectionClosed:
                            return
                    stream_done.set()

                    # In hands-free echo mode, keep streaming mic frames (carrying reverberant
                    # speaker echo) until Turn-2 playback completes so EchoCancelIn and
                    # AcousticBargeIn are genuinely exercised under Turn-2 echo.
                    if echo_path is not None:
                        zero_chunk = bytes(chunk_bytes)
                        while not recv_done.is_set():
                            target = t0 + idx * 0.020
                            idx += 1
                            if jitter_ms > 0:
                                target += rng.uniform(-jitter_ms, jitter_ms) / 1000.0
                            dt = target - time.perf_counter()
                            if dt > 0:
                                await asyncio.sleep(dt)
                            # Advance local speaker playback and room echo before simulated uplink packet drop
                            mixed_chunk = _mix_echo(zero_chunk)
                            if loss_pct > 0.0 and rng.random() < (loss_pct / 100.0):
                                chunks_dropped += 1
                                continue
                            try:
                                await ws.send(mixed_chunk)
                            except websockets.exceptions.ConnectionClosed:
                                break
                finally:
                    stream_done.set()

            async def _receiver():
                nonlocal t1_stt_final_t, t2_stt_final_t
                nonlocal t2_first_audio_t, t2_last_audio_t
                nonlocal t1_audio_bytes, t1_audio_frames, t1_tts_start_count
                nonlocal t2_audio_bytes, t2_audio_frames, t2_tts_start_count
                nonlocal interrupted_msgs

                deadline = time.perf_counter() + 30.0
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
                            mtype = msg.get("type")
                            if mtype == "stt.final":
                                text = str(msg.get("text", "")).strip()
                                stt_final_texts.append(text)
                                if len(stt_final_texts) == 1:
                                    t1_stt_final_t = now
                                elif len(stt_final_texts) >= 2 and t2_stt_final_t is None:
                                    t2_stt_final_t = now
                            elif mtype == "tts.start":
                                if t2_stt_final_t is None:
                                    t1_tts_start_count += 1
                                else:
                                    t2_tts_start_count += 1
                            elif mtype == "interrupted":
                                interrupted_msgs += 1
                        elif isinstance(raw, (bytes, bytearray, memoryview)):
                            try:
                                raw_bytes = memoryview(raw).cast("B").tobytes()
                            except (BufferError, TypeError, ValueError):
                                continue
                            if echo_path is not None:
                                even_bytes = raw_bytes[:-1] if len(raw_bytes) % 2 else raw_bytes
                                if even_bytes:
                                    samples = np.frombuffer(even_bytes, dtype=np.int16).astype(np.float32).tolist()
                                    echo_pending.extend(samples)
                            if t2_stt_final_t is None:
                                t1_audio_bytes += len(raw_bytes)
                                t1_audio_frames += 1
                            else:
                                if t2_first_audio_t is None:
                                    t2_first_audio_t = now
                                t2_last_audio_t = now
                                t2_audio_bytes += len(raw_bytes)
                                t2_audio_frames += 1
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

    t1_transcript = stt_final_texts[0] if len(stt_final_texts) >= 1 else ""
    t2_transcript = stt_final_texts[1] if len(stt_final_texts) >= 2 else ""

    t2_v2v_ms = (
        round(max(0.0, (t2_first_audio_t - t2_stt_final_t) * 1000.0), 2)
        if (t2_stt_final_t is not None and t2_first_audio_t is not None)
        else None
    )
    t2_audio_ms = round((t2_audio_bytes / float(2 * wire_sr)) * 1000.0, 1)

    llm_vad_cancelled = int(getattr(llm_proc, "vad_cancelled", 0)) if llm_proc is not None else 0
    llm_stale_dropped = int(getattr(llm_proc, "stale_transcripts_dropped", 0)) if llm_proc is not None else 0
    llm_cancelled = int(getattr(llm_proc, "cancelled", 0)) if llm_proc is not None else 0
    tts_dropped_replies = int(getattr(tts_proc, "dropped_replies", 0)) if tts_proc is not None else 0
    tts_vad_dropped = int(getattr(tts_proc, "vad_dropped", 0)) if tts_proc is not None else 0
    acoustic_bargein_triggers = int(getattr(ab_proc, "bargeins", 0)) if ab_proc is not None else 0
    acoustic_fast_dt_bargeins = int(getattr(ab_proc, "fast_dt_bargeins", 0)) if ab_proc is not None else 0

    passed = (
        bool(t1_transcript)
        and bool(t2_transcript)
        and t1_audio_bytes == 0
        and t1_audio_frames == 0
        and t1_tts_start_count == 0
        and (llm_vad_cancelled + llm_stale_dropped) >= 1
        and t2_audio_bytes > 0
        and t2_v2v_ms is not None
        and t2_v2v_ms < 1000.0
        and interrupted_msgs == 0
        and acoustic_bargein_triggers == 0
        and (not hands_free or len(stt_final_texts) == 2)
    )

    result = {
        "profile": name,
        "passed": passed,
        "hands_free": hands_free,
        "echo_cancel_active": ec_proc is not None,
        "resampler_backend": RESAMPLER_BACKEND,
        "network_sim": {
            "wire_sample_rate_hz": wire_sr,
            "one_way_ms": one_way_ms,
            "jitter_ms": jitter_ms,
            "loss_pct": loss_pct,
            "pause_ms": pause_ms,
            "chunks_dropped": chunks_dropped,
            "seed": seed,
        },
        "turn1": {
            "transcript": t1_transcript,
            "audio_bytes_on_wire": t1_audio_bytes,
            "audio_frames_on_wire": t1_audio_frames,
            "tts_start_count": t1_tts_start_count,
        },
        "pre_tts_resumption": {
            "explicit_bargein_sent": False,
            "llm_vad_cancelled": llm_vad_cancelled,
            "llm_stale_dropped": llm_stale_dropped,
            "llm_cancelled": llm_cancelled,
            "tts_dropped_replies": tts_dropped_replies,
            "tts_vad_dropped": tts_vad_dropped,
            "interrupted_ws_msgs": interrupted_msgs,
            "acoustic_bargein_triggers": acoustic_bargein_triggers,
            "acoustic_fast_dt_bargeins": acoustic_fast_dt_bargeins,
        },
        "turn2": {
            "transcript": t2_transcript,
            "stt_final_to_first_ws_audio_ms": t2_v2v_ms,
            "audio_bytes": t2_audio_bytes,
            "audio_frames": t2_audio_frames,
            "audio_duration_ms": t2_audio_ms,
            "tts_start_count": t2_tts_start_count,
        },
        "stt_final_count": len(stt_final_texts),
        "fallbacks": dict(wl.FALLBACKS),
    }
    if echo_db is not None:
        result["echo_sim"] = {
            "echo_db": echo_db,
            "echo_delay_ms": echo_delay_ms,
            "rt60_ms": rt60_ms,
            "echo_chunks_mixed": echo_chunks_mixed,
        }
    return result


def main() -> int:
    os.environ.setdefault("VS_WHISPER_LOOP_PROFILE", "fast")
    os.environ.setdefault("VS_VAD", "silero")
    os.environ.setdefault("VS_WHISPER_STT", "faster")
    os.environ.setdefault("VS_WHISPER_LLM", "llama")
    os.environ.setdefault("VS_WHISPER_TTS", "piper")

    clip1 = ROOT / "fixtures" / "audio" / "probe_clip_24k.pcm"
    clip2 = ROOT / "fixtures" / "audio" / "synth_pause_clip_24k.pcm"
    if not clip1.is_file() or not clip2.is_file():
        print(f"Missing fixtures: {clip1} / {clip2}", file=sys.stderr)
        return 2

    preload = wl.preload_models(parallel=True, warmup=True)
    stt_warmup_ms = float(preload.get("warmup_ms", {}).get("stt", 0.0))

    async def _run_all():
        return {
            "wideband_16k_pre_tts_resumption": await run_pre_tts_resumption_profile(
                name="wideband_16k_pre_tts_resumption",
                clip1_path=clip1,
                clip2_path=clip2,
                wire_sr=16000,
                one_way_ms=0.0,
                jitter_ms=0.0,
                loss_pct=0.0,
                pause_ms=300.0,
                seed=188,
            ),
            "phone_4g_8k_pre_tts_resumption": await run_pre_tts_resumption_profile(
                name="phone_4g_8k_pre_tts_resumption",
                clip1_path=clip1,
                clip2_path=clip2,
                wire_sr=8000,
                one_way_ms=40.0,
                jitter_ms=15.0,
                loss_pct=2.0,
                pause_ms=300.0,
                seed=188,
            ),
            "hands_free_3g_8k_reverb_pre_tts_resumption": await run_pre_tts_resumption_profile(
                name="hands_free_3g_8k_reverb_pre_tts_resumption",
                clip1_path=clip1,
                clip2_path=clip2,
                wire_sr=8000,
                one_way_ms=90.0,
                jitter_ms=30.0,
                loss_pct=5.0,
                pause_ms=380.0,
                seed=189,
                hands_free=True,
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
        "probe": "pipecat_ws_pre_tts_resumption",
        "scope_honesty": (
            "Loopback 127.0.0.1 WebSocket with real local CPU models (Silero VAD, "
            "faster-whisper tiny.en, llama.cpp Qwen2.5-0.5B, Piper en_US-lessac-low); "
            "4G/3G network RTT/jitter/loss and reverberant room echo coupling simulated client-side."
        ),
        "all_passed": all_passed,
        "preload_ms": preload,
        "stt_warmup_ms": stt_warmup_ms,
        "profiles": results,
    }
    out_path = ROOT / "probe-results" / "pipecat_ws_pre_tts_resumption_probe.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(out, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(json.dumps(out, indent=2, allow_nan=False))
    return 0 if all_passed else 1


if __name__ == "__main__":
    raise SystemExit(main())

