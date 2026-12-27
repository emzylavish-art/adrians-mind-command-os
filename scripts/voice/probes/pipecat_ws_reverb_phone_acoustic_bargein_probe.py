"""Hands-free acoustic barge-in probe under reverberant echo (RT60=400 ms) and 8 kHz phone-width WS wire.

Tests server/pipecat/ws_server.py with real local CPU models (Silero VAD, faster-whisper tiny.en,
llama.cpp Qwen2.5-0.5B, Piper en_US-lessac-low), EchoCancelIn (VS_ECHO_GUARD=mdf), and
AcousticBargeIn (zero explicit client JSON bargein frames) across 3 matrix profiles x 2 cases:

  1. reverb_16k_rt60_400ms: 16 kHz wire, -12 dB / 40 ms delay + RT60=400 ms exponential RIR
  2. phone_8k_linear:        8 kHz phone-width wire (in/out 8 kHz, pipeline 16 kHz), -12 dB / 40 ms linear echo
  3. phone_8k_reverb_400ms:  8 kHz phone-width wire, -12 dB / 40 ms delay + RT60=400 ms exponential RIR

Each profile runs:
  - echo_only_no_false_bargein: Turn 1 + continuous simulated echo, 0 Turn-2 speech -> 0 false acoustic barge-ins.
  - acoustic_bargein_turn2_recovery: Turn 1 + continuous simulated echo, Turn-2 user speech mixed 400 ms
    after Turn-1 audio begins -> acoustic InterruptionFrame, 0 Turn-1 bleed after ack, clean Turn-2
    transcript + <1s Turn-2 V2V.

Scope honesty: runs on loopback 127.0.0.1 WebSocket with simulated linear/reverberant (-12 dB, 40 ms,
RT60=400 ms synthetic RIR) acoustic echo coupling (not a real room, speaker, or microphone), and Turn 2
uses synthetic Piper speech (synth_pause_clip_24k.pcm).
"""

from __future__ import annotations

import asyncio
import collections
import json
import math
import os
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


def _has_control_chars(value: str) -> bool:
    return any(ord(ch) < 32 or ord(ch) == 127 for ch in value)


def _validate_pos_int(val: int, name: str) -> int:
    if isinstance(val, bool) or not isinstance(val, int) or val <= 0 or val > sys.maxsize:
        raise ValueError(f"{name} must be a positive int <= sys.maxsize, got {val!r}")
    return val


def _validate_nonneg_int(val: int, name: str) -> int:
    if isinstance(val, bool) or not isinstance(val, int) or val < 0 or val > sys.maxsize:
        raise ValueError(f"{name} must be a non-negative int <= sys.maxsize, got {val!r}")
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


def _validate_clip(clip: np.ndarray, name: str, *, allow_empty: bool = False) -> np.ndarray:
    arr = np.asarray(clip, dtype=np.float32)
    if arr.ndim != 1:
        raise ValueError(f"{name} must be 1-D, got shape {arr.shape}")
    if not allow_empty and len(arr) == 0:
        raise ValueError(f"{name} must be non-empty")
    if len(arr) > 0 and not np.all(np.isfinite(arr)):
        raise ValueError(f"{name} must contain only finite samples")
    return arr


def _load_clip_f32(path: Path, wire_sr: int, max_secs: float, pad_silence_s: float = 1.0) -> np.ndarray:
    _validate_pos_int(wire_sr, "wire_sr")
    _validate_finite(max_secs, "max_secs", min_val=0.0, strict_min=True)
    _validate_finite(pad_silence_s, "pad_silence_s", min_val=0.0)
    raw = path.read_bytes()
    if len(raw) % 2:
        raw = raw[:-1]
    src_sr = 24000
    try:
        max_samples_f = float(max_secs) * src_sr
        pad_samples_f = float(pad_silence_s) * wire_sr
    except OverflowError as exc:
        raise ValueError(f"clip duration parameters overflow finite bounds for {path}") from exc
    if not (math.isfinite(max_samples_f) and math.isfinite(pad_samples_f)):
        raise ValueError(f"clip duration parameters overflow finite bounds for {path}")
    clipped = raw[: int(max_samples_f) * 2]
    if not clipped:
        raise ValueError(f"clip {path} is empty")
    pcm = resample_pcm16_mono(clipped, src_sr, wire_sr)
    samples = np.frombuffer(pcm, dtype=np.int16).astype(np.float32)
    pad = np.zeros(int(pad_samples_f), dtype=np.float32)
    return np.concatenate([samples, pad])


def build_reverb_rir(sr: int, rt60_ms: float, seed: int = 77) -> np.ndarray:
    """Synthetic exponential-decay room impulse response matching echo_doubletalk_reverb_probe.py."""
    _validate_pos_int(sr, "sr")
    _validate_finite(rt60_ms, "rt60_ms", min_val=0.0)
    _validate_nonneg_int(seed, "seed")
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


class StreamingEchoPath:
    """Causal sample-accurate delay + FIR (RIR) echo simulator at wire sample rate."""

    def __init__(self, sr: int, echo_db: float, delay_ms: float, rt60_ms: float, seed: int = 77) -> None:
        _validate_pos_int(sr, "sr")
        _validate_finite(echo_db, "echo_db")
        _validate_finite(delay_ms, "delay_ms", min_val=0.0)
        _validate_finite(rt60_ms, "rt60_ms", min_val=0.0)
        _validate_nonneg_int(seed, "seed")
        try:
            gain = 10.0 ** (echo_db / 20.0)
            delay_f = sr * delay_ms / 1000.0
        except OverflowError as exc:
            raise ValueError("echo path parameters overflow finite bounds") from exc
        if not (math.isfinite(gain) and math.isfinite(delay_f)):
            raise ValueError("echo path parameters overflow finite bounds")
        self.gain = float(gain)
        self.delay_samples = int(delay_f)
        self.rir = build_reverb_rir(sr, rt60_ms, seed=seed)
        self._delay_buf = collections.deque([0.0] * self.delay_samples)
        self._hist = np.zeros(max(0, len(self.rir) - 1), dtype=np.float32)

    def process(self, speaker_chunk: np.ndarray) -> np.ndarray:
        arr = np.asarray(speaker_chunk, dtype=np.float32)
        if len(arr) == 0:
            return np.zeros(0, dtype=np.float32)
        if not np.all(np.isfinite(arr)):
            raise ValueError("speaker_chunk must contain only finite samples")
        # Apply fixed acoustic delay
        delayed = np.empty(len(arr), dtype=np.float32)
        if self.delay_samples > 0:
            for i, s in enumerate(arr):
                self._delay_buf.append(float(s))
                delayed[i] = self._delay_buf.popleft()
        else:
            delayed[:] = arr

        if len(self.rir) == 1:
            return delayed * (self.gain * float(self.rir[0]))

        # Causal FIR convolution with state carryover
        x = np.concatenate([self._hist, delayed])
        y = np.convolve(x, self.rir, mode="valid")
        self._hist = x[-(len(self.rir) - 1) :].copy()
        return (y * self.gain).astype(np.float32)


async def run_case(
    profile: str,
    name: str,
    wire_sr: int,
    clip1: np.ndarray,
    clip2: np.ndarray | None,
    echo_db: float = -12.0,
    echo_delay_ms: float = 40.0,
    rt60_ms: float = 0.0,
    bargein_after_ms: float = 400.0,
) -> dict:
    if not isinstance(profile, str) or not profile.strip():
        raise ValueError(f"profile must be a non-empty string, got {profile!r}")
    if _has_control_chars(profile):
        raise ValueError(f"profile must not contain control characters, got {profile!r}")
    if not isinstance(name, str) or not name.strip():
        raise ValueError(f"name must be a non-empty string, got {name!r}")
    if _has_control_chars(name):
        raise ValueError(f"name must not contain control characters, got {name!r}")
    _validate_pos_int(wire_sr, "wire_sr")
    clip1 = _validate_clip(clip1, "clip1")
    if clip2 is not None:
        clip2 = _validate_clip(clip2, "clip2")
    _validate_finite(echo_db, "echo_db")
    _validate_finite(echo_delay_ms, "echo_delay_ms", min_val=0.0)
    _validate_finite(rt60_ms, "rt60_ms", min_val=0.0)
    _validate_finite(bargein_after_ms, "bargein_after_ms", min_val=0.0)
    port = _free_port()
    events: list[dict] = []
    pipeline_sr = 16000
    chunk_ms = 20
    chunk_samples = wire_sr * chunk_ms // 1000
    if chunk_samples <= 0:
        raise ValueError(f"wire_sr={wire_sr!r} yields invalid {chunk_ms} ms chunk size")
    try:
        _echo_gain_f = 10.0 ** (float(echo_db) / 20.0)
        _echo_delay_f = wire_sr * float(echo_delay_ms) / 1000.0
        _rir_len_f = wire_sr * float(rt60_ms) / 1000.0
    except OverflowError as exc:
        raise ValueError("echo parameters overflow finite bounds") from exc
    if not (math.isfinite(_echo_gain_f) and math.isfinite(_echo_delay_f) and math.isfinite(_rir_len_f)):
        raise ValueError("echo parameters overflow finite bounds")

    transport, pipeline, worker = build_ws_worker(
        host="127.0.0.1",
        port=port,
        mode="pipecat",
        audio_in_sample_rate=wire_sr,
        audio_out_sample_rate=wire_sr,
        pipeline_sample_rate=pipeline_sr,
        use_real_local=True,
        hands_free=True,
        emit=events.append,
        forward_speak_events=True,
    )
    ec_proc = next((p for p in pipeline._processors if type(p).__name__ == "EchoCancelIn"), None)
    ready = asyncio.Event()

    @transport.event_handler("on_websocket_ready")
    async def _on_ready(_t):
        ready.set()

    runner = WorkerRunner(handle_sigint=False)
    await runner.add_workers(worker)
    server_task = asyncio.create_task(runner.run())

    t1_first_audio_t: float | None = None
    t2_speech_start_t: float | None = None
    acoustic_inter_t: float | None = None
    acoustic_inter_count = 0
    speaker_muted = False

    turn1_stt_text: str | None = None
    turn1_audio_bytes = 0
    turn1_bleed_after_ack = 0

    turn2_stt_final_t: float | None = None
    turn2_stt_text: str | None = None
    turn2_first_audio_t: float | None = None
    turn2_audio_bytes = 0
    turn2_audio_frames = 0
    in_turn2_phase = False
    t2_done = asyncio.Event()
    last_t1_audio_t: float | None = None

    echo_pending: collections.deque[float] = collections.deque()
    echo_path = StreamingEchoPath(wire_sr, echo_db, echo_delay_ms, rt60_ms)

    try:
        await asyncio.wait_for(ready.wait(), timeout=10.0)
        async with websockets.connect(f"ws://127.0.0.1:{port}", max_size=None) as ws:
            recv_done = asyncio.Event()

            async def receiver():
                nonlocal t1_first_audio_t, acoustic_inter_t, acoustic_inter_count
                nonlocal speaker_muted, turn1_audio_bytes, turn1_bleed_after_ack
                nonlocal turn2_audio_bytes, turn2_audio_frames, turn2_stt_final_t
                nonlocal turn2_stt_text, turn2_first_audio_t, turn1_stt_text
                nonlocal in_turn2_phase, last_t1_audio_t
                try:
                    async for msg in ws:
                        now = time.perf_counter()
                        if isinstance(msg, (bytes, bytearray, memoryview)):
                            try:
                                raw_bytes = memoryview(msg).cast("B").tobytes()
                            except (BufferError, TypeError, ValueError):
                                continue
                            even_bytes = raw_bytes[: len(raw_bytes) & ~1]
                            if not in_turn2_phase:
                                if not speaker_muted:
                                    if even_bytes:
                                        samples = np.frombuffer(even_bytes, dtype=np.int16).astype(np.float32)
                                        echo_pending.extend(samples.tolist())
                                if t1_first_audio_t is None:
                                    t1_first_audio_t = now
                                last_t1_audio_t = now
                                if acoustic_inter_t is not None:
                                    turn1_bleed_after_ack += len(raw_bytes)
                                else:
                                    turn1_audio_bytes += len(raw_bytes)
                            else:
                                if turn2_stt_final_t is not None:
                                    if turn2_first_audio_t is None:
                                        turn2_first_audio_t = now
                                    turn2_audio_bytes += len(raw_bytes)
                                    turn2_audio_frames += 1
                        else:
                            try:
                                data = json.loads(msg)
                            except (json.JSONDecodeError, TypeError):
                                continue
                            if not isinstance(data, Mapping):
                                continue
                            mtype = data.get("type")
                            if mtype == "interrupted" and data.get("source") == "acoustic":
                                acoustic_inter_count += 1
                                if acoustic_inter_t is None and t2_speech_start_t is not None:
                                    acoustic_inter_t = now
                                    speaker_muted = True
                                    echo_pending.clear()
                            elif mtype == "stt.final":
                                if turn1_stt_text is None:
                                    turn1_stt_text = data.get("text")
                                elif clip2 is None:
                                    if turn2_stt_text is None:
                                        turn2_stt_text = data.get("text")
                                elif turn2_stt_final_t is None and t2_speech_start_t is not None:
                                    turn2_stt_final_t = now
                                    turn2_stt_text = data.get("text")
                                    in_turn2_phase = True
                            elif mtype == "tts.end" and in_turn2_phase and turn2_audio_bytes > 0:
                                t2_done.set()
                except websockets.ConnectionClosed:
                    pass
                finally:
                    recv_done.set()

            recv_task = asyncio.create_task(receiver())
            try:

                t_base = time.perf_counter()
                tick = 0
                c1_pos = 0
                c2_pos = 0
                c2_active = False

                while True:
                    if recv_task.done():
                        break
                    now = time.perf_counter()
                    if (
                        clip2 is not None
                        and not c2_active
                        and t1_first_audio_t is not None
                        and (now - t1_first_audio_t) * 1000.0 >= bargein_after_ms
                    ):
                        c2_active = True
                        t2_speech_start_t = now

                    user_chunk = np.zeros(chunk_samples, dtype=np.float32)
                    if c1_pos < len(clip1):
                        end = min(c1_pos + chunk_samples, len(clip1))
                        user_chunk[: end - c1_pos] += clip1[c1_pos:end]
                        c1_pos = end
                    if c2_active and clip2 is not None and c2_pos < len(clip2):
                        end = min(c2_pos + chunk_samples, len(clip2))
                        user_chunk[: end - c2_pos] += clip2[c2_pos:end]
                        c2_pos = end

                    spk_chunk = np.zeros(chunk_samples, dtype=np.float32)
                    if not speaker_muted and echo_pending:
                        for i in range(chunk_samples):
                            if echo_pending:
                                spk_chunk[i] = echo_pending.popleft()
                            else:
                                break
                    echo_chunk = echo_path.process(spk_chunk)

                    mix = np.clip(np.rint(user_chunk + echo_chunk), -32768, 32767).astype(np.int16).tobytes()
                    try:
                        await ws.send(mix)
                    except websockets.ConnectionClosed:
                        break

                    tick += 1
                    target = t_base + tick * (chunk_ms / 1000.0)
                    dt = target - time.perf_counter()
                    if dt > 0:
                        await asyncio.sleep(dt)

                    if clip2 is None:
                        # Wait for Turn 1 + reverb tail + 0.8 s quiet margin
                        quiet_margin = 0.8 + (rt60_ms / 1000.0)
                        if (
                            t1_first_audio_t is not None
                            and last_t1_audio_t is not None
                            and not echo_pending
                            and (time.perf_counter() - last_t1_audio_t) >= quiet_margin
                        ):
                            break
                        if tick * chunk_ms >= 13000:
                            break
                    else:
                        if c2_active and c2_pos >= len(clip2):
                            if not t2_done.is_set() and not recv_done.is_set():
                                t2_wait = asyncio.create_task(t2_done.wait())
                                rd_wait = asyncio.create_task(recv_done.wait())
                                try:
                                    await asyncio.wait(
                                        {t2_wait, rd_wait},
                                        timeout=12.0,
                                        return_when=asyncio.FIRST_COMPLETED,
                                    )
                                finally:
                                    for wt in (t2_wait, rd_wait):
                                        if not wt.done():
                                            wt.cancel()
                                    await asyncio.gather(t2_wait, rd_wait, return_exceptions=True)
                            if not recv_done.is_set():
                                await asyncio.sleep(0.3)
                            break
                        if tick * chunk_ms >= 15000:
                            break


                if recv_task.done() and not recv_task.cancelled():
                    recv_exc = recv_task.exception()
                    if recv_exc is not None:
                        raise recv_exc
            finally:
                if not recv_task.done():
                    recv_task.cancel()
                await asyncio.gather(recv_task, return_exceptions=True)
    finally:
        try:
            await worker.queue_frame(EndFrame())
            await asyncio.wait_for(server_task, timeout=10.0)
        except BaseException:
            if not server_task.done():
                server_task.cancel()
            await asyncio.gather(server_task, return_exceptions=True)

    # Measure Turn-2 clip leading silence (20 ms frames below RMS 200 / -44 dBFS)
    leading_silence_ms = 0.0
    if clip2 is not None and len(clip2) >= chunk_samples:
        for off in range(0, len(clip2) - chunk_samples + 1, chunk_samples):
            rms = float(np.sqrt(np.mean(clip2[off : off + chunk_samples] ** 2)))
            if rms >= 200.0:
                leading_silence_ms = round(off * 1000.0 / wire_sr, 2)
                break

    detect_ms = (
        round(max(0.0, (acoustic_inter_t - t2_speech_start_t) * 1000.0), 2)
        if (acoustic_inter_t is not None and t2_speech_start_t is not None)
        else None
    )
    detect_from_onset_ms = (
        round(detect_ms - leading_silence_ms, 2)
        if detect_ms is not None
        else None
    )
    t2_v2v_ms = (
        round(max(0.0, (turn2_first_audio_t - turn2_stt_final_t) * 1000.0), 2)
        if (turn2_first_audio_t is not None and turn2_stt_final_t is not None)
        else None
    )

    if clip2 is None:
        ok = (
            turn1_audio_bytes > 0
            and acoustic_inter_count == 0
            and turn2_stt_text is None
        )
    else:
        ok = (
            turn1_audio_bytes > 0
            and acoustic_inter_count >= 1
            and (detect_from_onset_ms is not None and detect_from_onset_ms >= 50.0 and detect_from_onset_ms < 800.0)
            and turn1_bleed_after_ack == 0
            and bool(turn2_stt_text)
            and "lagos" in (turn2_stt_text or "").lower()
            and turn2_audio_bytes > 0
            and (t2_v2v_ms is not None and 0.0 <= t2_v2v_ms < 1000.0)
        )

    ec_stats = None
    if ec_proc is not None:
        ec_stats = {
            "frames": getattr(ec_proc, "frames", 0),
            "gated": getattr(ec_proc, "gated", 0),
            "level_gated": getattr(ec_proc, "level_gated", 0),
            "corr_gated": getattr(ec_proc, "corr_gated", 0),
        }

    return {
        "profile": profile,
        "name": name,
        "ok": ok,
        "wire_sr": wire_sr,
        "rt60_ms": rt60_ms,
        "echo_db": echo_db,
        "echo_delay_ms": echo_delay_ms,
        "turn1_stt_text": turn1_stt_text,
        "turn1_audio_bytes": turn1_audio_bytes,
        "acoustic_interrupted_count": acoustic_inter_count,
        "turn2_clip_leading_silence_ms": leading_silence_ms if clip2 is not None else None,
        "acoustic_bargein_detect_ms": detect_ms,
        "acoustic_bargein_from_speech_onset_ms": detect_from_onset_ms,
        "turn1_bleed_after_ack_bytes": turn1_bleed_after_ack,
        "turn2_stt_text": turn2_stt_text,
        "turn2_stt_final_to_first_ws_audio_ms": t2_v2v_ms,
        "turn2_audio_bytes": turn2_audio_bytes,
        "turn2_audio_frames": turn2_audio_frames,
        "echo_cancel": ec_stats,
    }


async def main() -> None:
    os.environ["VS_VAD"] = "silero"
    os.environ["VS_WHISPER_STT"] = "faster"
    # Opt-in STT model override (cycle 808, as cycle 802); default stays tiny.en.
    os.environ["VS_WHISPER_MODEL"] = os.environ.get("VS_PROBE_WHISPER_MODEL", "").strip() or "tiny.en"
    os.environ["VS_WHISPER_LLM"] = "llama"
    os.environ["VS_WHISPER_TTS"] = "piper"
    # Clear any ambient VS_ECHO_* / VS_ACOUSTIC_* overrides so hands_free=True preset is exercised end-to-end
    for k in [k for k in os.environ if k.startswith(("VS_ECHO_", "VS_ACOUSTIC_"))]:
        del os.environ[k]

    clip1_path = ROOT / "fixtures/audio/probe_clip_24k.pcm"
    clip2_path = ROOT / "fixtures/audio/synth_pause_clip_24k.pcm"
    if not clip1_path.is_file() or not clip2_path.is_file():
        print(f"Missing fixtures: {clip1_path} / {clip2_path}", file=sys.stderr)
        sys.exit(2)

    preload = wl.preload_models(parallel=True, warmup=True)
    clip1_16k = _load_clip_f32(clip1_path, 16000, max_secs=3.2, pad_silence_s=1.0)
    clip2_16k = _load_clip_f32(clip2_path, 16000, max_secs=2.4, pad_silence_s=1.0)
    clip1_8k = _load_clip_f32(clip1_path, 8000, max_secs=3.2, pad_silence_s=1.0)
    clip2_8k = _load_clip_f32(clip2_path, 8000, max_secs=2.4, pad_silence_s=1.0)

    profiles = [
        ("reverb_16k_rt60_400ms", 16000, 400.0, clip1_16k, clip2_16k),
        ("phone_8k_linear", 8000, 0.0, clip1_8k, clip2_8k),
        ("phone_8k_reverb_400ms", 8000, 400.0, clip1_8k, clip2_8k),
    ]

    cases = []
    for prof, wsr, rt60, c1, c2 in profiles:
        r_eo = await run_case(prof, f"{prof}__echo_only", wsr, c1, None, rt60_ms=rt60)
        r_eo = dict(r_eo) if isinstance(r_eo, Mapping) else r_eo
        print(json.dumps(r_eo, allow_nan=False), flush=True)
        cases.append(r_eo)
        r_bi = await run_case(prof, f"{prof}__acoustic_bargein", wsr, c1, c2, rt60_ms=rt60)
        r_bi = dict(r_bi) if isinstance(r_bi, Mapping) else r_bi
        print(json.dumps(r_bi, allow_nan=False), flush=True)
        cases.append(r_bi)

    all_ok = bool(cases) and all(isinstance(c, Mapping) and c.get("ok") is True for c in cases)
    result = {
        "label": (
            "MEASURED LOCAL: real local CPU models + EchoCancelIn(mdf) + Silero VAD + AcousticBargeIn "
            "over live loopback 127.0.0.1 WebSocket under reverberant (RT60=400 ms synthetic RIR) and "
            "8 kHz phone-width wire resampling (not a real room/speaker/mic)."
        ),
        "resampler_backend": RESAMPLER_BACKEND,
        "preload": preload,
        "fallbacks": dict(wl.FALLBACKS),
        "all_ok": all_ok,
        "passed": sum(1 for c in cases if isinstance(c, Mapping) and c.get("ok") is True),
        "total": len(cases),
        "cases": cases,
    }
    out_path = ROOT / "probe-results/pipecat_ws_reverb_phone_acoustic_bargein_cycle146.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(result, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(f"ALL_OK={all_ok} ({result['passed']}/{result['total']}) -> {out_path}")
    if not all_ok:
        sys.exit(1)


if __name__ == "__main__":
    asyncio.run(main())
