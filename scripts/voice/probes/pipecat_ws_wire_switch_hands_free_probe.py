#!/usr/bin/env python3
"""Cycle 472 live hands-free (--hands-free --real-local) mid-call 16 kHz -> 8 kHz -> 16 kHz
echo + acoustic barge-in probe over a SINGLE WebSocket connection.

Verifies:
1. Echo-only across 16 kHz -> 8 kHz -> 16 kHz in-place wire.config switches (zero reconnects):
   - 0 false acoustic barge-ins in every bandwidth phase
   - EchoCancelIn resets cleanly on wire.config change and re-converges in each phase
   - Real measured ERLE (dB) during active playback in 16 kHz, 8 kHz, and restored 16 kHz
2. Full-duplex acoustic barge-in + sub-1s Turn-2 recovery in each phase (16 kHz -> 8 kHz -> 16 kHz)
   over the SAME WebSocket connection:
   - 0 false barge-ins before user speech onset
   - Real acoustic barge-in fires < 800 ms from speech onset with 0 post-ack bleed
   - Recovery turn STT transcribes "lagos" and hits sub-1000 ms STT-final-to-first-WS-audio

Honest scope note: Real local CPU models (Silero VAD, faster-whisper tiny.en, llama.cpp,
Piper TTS, MDF EchoCancelIn) + real 8 kHz <-> 16 kHz wire PCM16 resampling over live
127.0.0.1 WebSocket, with simulated linear -12 dB / 40 ms acoustic echo coupling
(not a real room/speaker/mic or cellular radio link).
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
from typing import Any

import numpy as np
import websockets

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "server/pipecat"))
sys.path.insert(0, str(ROOT / "server/whisper_loop"))

import loop as wl  # noqa: E402
import ws_server as ws_mod  # noqa: E402
from pipecat.frames.frames import EndFrame, InputAudioRawFrame  # noqa: E402
from pipecat.pipeline.runner import WorkerRunner  # noqa: E402
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor  # noqa: E402
from ws_server import RESAMPLER_BACKEND, build_ws_worker, resample_pcm16_mono  # noqa: E402


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _has_control_chars(value: str) -> bool:
    return any(ord(ch) < 32 or ord(ch) == 127 for ch in value)


def _validate_pos_int(value: int, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0 or value > sys.maxsize:
        raise ValueError(f"{name} must be a positive int <= sys.maxsize, got {value!r}")
    return value


def _validate_nonneg_int(value: int, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0 or value > sys.maxsize:
        raise ValueError(f"{name} must be a non-negative int <= sys.maxsize, got {value!r}")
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


def _load_clip_16k_f32(path: Path, max_secs: float, pad_silence_s: float = 0.9) -> np.ndarray:
    _validate_finite(max_secs, "max_secs", min_val=0.0, strict_min=True)
    _validate_finite(pad_silence_s, "pad_silence_s", min_val=0.0)
    raw = path.read_bytes()
    if len(raw) % 2:
        raw = raw[:-1]
    if not raw:
        raise ValueError(f"clip {path} is empty")
    try:
        n24_f = float(max_secs) * 24000
        pad_f = float(pad_silence_s) * 16000
    except OverflowError as exc:
        raise ValueError(f"clip duration parameters overflow finite bounds for {path}") from exc
    if not (math.isfinite(n24_f) and math.isfinite(pad_f)):
        raise ValueError(f"clip duration parameters overflow finite bounds for {path}")
    pcm24 = np.frombuffer(raw, dtype=np.int16).astype(np.float32)
    n24 = min(len(pcm24), int(n24_f))
    if n24 <= 0:
        raise ValueError(f"clip {path} slice is empty for max_secs={max_secs!r}")
    pcm24 = pcm24[:n24]
    n16 = max(1, int(round(len(pcm24) * 16000 / 24000)))
    x_old = np.linspace(0.0, 1.0, len(pcm24), endpoint=False)
    x_new = np.linspace(0.0, 1.0, n16, endpoint=False)
    pcm16 = np.interp(x_new, x_old, pcm24).astype(np.float32)
    if pad_silence_s > 0:
        pcm16 = np.concatenate([pcm16, np.zeros(int(pad_f), dtype=np.float32)])
    return pcm16


def _clip_for_wire_sr(clip_16k: np.ndarray, wire_sr: int) -> np.ndarray:
    _validate_pos_int(wire_sr, "wire_sr")
    if len(clip_16k) == 0:
        raise ValueError("clip_16k must not be empty")
    if not np.all(np.isfinite(clip_16k)):
        raise ValueError("clip_16k must contain finite samples")
    if wire_sr == 16000:
        return clip_16k.copy()
    pcm_bytes = np.clip(np.round(clip_16k), -32768, 32767).astype(np.int16).tobytes()
    resampled = resample_pcm16_mono(pcm_bytes, 16000, wire_sr)
    return np.frombuffer(resampled, dtype=np.int16).astype(np.float32)


def _leading_silence_ms(clip: np.ndarray, sr: int, chunk_ms: int = 20) -> float:
    _validate_pos_int(sr, "sr")
    _validate_pos_int(chunk_ms, "chunk_ms")
    if len(clip) > 0 and not np.all(np.isfinite(clip)):
        raise ValueError("clip must contain finite samples")
    chunk_samples = max(1, sr * chunk_ms // 1000)
    for off in range(0, len(clip), chunk_samples):
        frame = clip[off : off + chunk_samples]
        if len(frame) and float(np.sqrt(np.mean(frame * frame))) >= 300.0:
            return round(off * 1000.0 / sr, 2)
    return 0.0


class _ErleTap(FrameProcessor):
    """Passive energy tap placed before/after EchoCancelIn to measure real ERLE during playback."""

    def __init__(self, ref: Any, bucket: dict[str, float], key: str) -> None:
        super().__init__()
        self._ref = ref
        self._bucket = bucket
        self._key = key

    async def process_frame(self, frame: Any, direction: FrameDirection) -> None:
        await super().process_frame(frame, direction)
        if isinstance(frame, InputAudioRawFrame) and frame.audio and self._ref.clock() < self._ref.play_end:
            raw = frame.audio[:-1] if len(frame.audio) % 2 else frame.audio
            arr = np.frombuffer(raw, dtype=np.int16).astype(np.float64)
            if len(arr) > 0:
                self._bucket[self._key] += float(arr @ arr)
                self._bucket[f"{self._key}_frames"] += 1.0
        await self.push_frame(frame, direction)


def _attach_erle_taps(pipeline: Any, ec_proc: Any) -> dict[str, float]:
    bucket: dict[str, float] = {"in": 0.0, "in_frames": 0.0, "out": 0.0, "out_frames": 0.0}
    procs = pipeline._processors
    idx = procs.index(ec_proc)
    tap_in = _ErleTap(ec_proc.ref, bucket, "in")
    tap_out = _ErleTap(ec_proc.ref, bucket, "out")
    # Re-link neighbor processors around ec_proc
    prev_p = procs[idx - 1]
    next_p = procs[idx + 1]
    prev_p.link(tap_in)
    tap_in.link(ec_proc)
    ec_proc.link(tap_out)
    tap_out.link(next_p)
    procs.insert(idx + 1, tap_out)
    procs.insert(idx, tap_in)
    return bucket


def _erle_db(bucket: dict[str, float]) -> float | None:
    if bucket["in_frames"] < 5 or bucket["in"] <= 1e-6:
        return None
    ratio = bucket["in"] / max(bucket["out"], 1e-9)
    return round(10.0 * math.log10(ratio), 2)


def _reset_bucket(bucket: dict[str, float]) -> None:
    bucket["in"] = 0.0
    bucket["in_frames"] = 0.0
    bucket["out"] = 0.0
    bucket["out_frames"] = 0.0


async def _switch_wire_sr(
    ws: Any,
    wire_sr: int,
    wire_ack_q: asyncio.Queue[int],
    ec_proc: Any,
    recv_done: asyncio.Event | None = None,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    await ws.send(json.dumps({"type": "wire.config", "sample_rate": wire_sr}))
    if recv_done is None:
        acked = await asyncio.wait_for(wire_ack_q.get(), timeout=5.0)
    else:
        get_task = asyncio.create_task(wire_ack_q.get())
        rd_task = asyncio.create_task(recv_done.wait())
        try:
            done, _ = await asyncio.wait(
                {get_task, rd_task},
                timeout=5.0,
                return_when=asyncio.FIRST_COMPLETED,
            )
            if get_task in done:
                acked = get_task.result()
            elif rd_task in done:
                raise asyncio.TimeoutError("receiver exited before wire.config ack")
            else:
                raise asyncio.TimeoutError("timed out waiting for wire.config ack")
        finally:
            for wt in (get_task, rd_task):
                if not wt.done():
                    wt.cancel()
            await asyncio.gather(get_task, rd_task, return_exceptions=True)
    rtt_ms = round(max(0.0, (time.perf_counter() - t0) * 1000.0), 2)
    return {
        "requested_sr": wire_sr,
        "acked_sr": acked,
        "ack_rtt_ms": rtt_ms,
        "aec_converged_after_switch": bool(ec_proc._aec_converged) if ec_proc is not None else None,
        "last_lag_after_switch": ec_proc.last_lag if ec_proc is not None else None,
    }


async def run_case(
    name: str,
    clip1_16k: np.ndarray,
    clip2_16k: np.ndarray | None,
    phases: list[int],
    echo_db: float = -12.0,
    echo_delay_ms: int = 40,
    bargein_after_tts_s: float = 0.50,
) -> dict[str, Any]:
    if not isinstance(name, str) or not name.strip():
        raise ValueError(f"name must be a non-empty string, got {name!r}")
    if _has_control_chars(name):
        raise ValueError(f"name must not contain control characters, got {name!r}")
    if not phases:
        raise ValueError("phases must not be empty")
    for sr in phases:
        _validate_pos_int(sr, "phases sample rate")
    if len(clip1_16k) == 0 or not np.all(np.isfinite(clip1_16k)):
        raise ValueError("clip1_16k must be non-empty and finite")
    if clip2_16k is not None and (len(clip2_16k) == 0 or not np.all(np.isfinite(clip2_16k))):
        raise ValueError("clip2_16k must be non-empty and finite when provided")
    _validate_finite(echo_db, "echo_db")
    _validate_nonneg_int(echo_delay_ms, "echo_delay_ms")
    _validate_finite(bargein_after_tts_s, "bargein_after_tts_s", min_val=0.0)
    chunk_ms = 20
    for sr in phases:
        if sr * chunk_ms // 1000 <= 0:
            raise ValueError(f"phase sample rate {sr!r} yields invalid {chunk_ms} ms chunk size")
    try:
        echo_gain = 10.0 ** (float(echo_db) / 20.0)
    except OverflowError as exc:
        raise ValueError(f"echo_db={echo_db!r} overflows finite echo_gain") from exc
    if not math.isfinite(echo_gain):
        raise ValueError(f"echo_db={echo_db!r} overflows finite echo_gain")
    port = _free_port()
    events: list[dict[str, Any]] = []
    transport, pipeline, worker = build_ws_worker(
        host="127.0.0.1",
        port=port,
        mode="pipecat",
        audio_in_sample_rate=phases[0],
        audio_out_sample_rate=phases[0],
        pipeline_sample_rate=16000,
        use_real_local=True,
        hands_free=True,
        emit=events.append,
        forward_speak_events=True,
    )
    ec_proc = next((p for p in pipeline._processors if type(p).__name__ == "EchoCancelIn"), None)
    assert ec_proc is not None, "EchoCancelIn missing in hands_free=True pipeline"
    erle_bucket = _attach_erle_taps(pipeline, ec_proc)

    ready = asyncio.Event()

    @transport.event_handler("on_websocket_ready")
    async def _on_ready(_t):
        ready.set()

    runner = WorkerRunner(handle_sigint=False)
    await runner.add_workers(worker)
    server_task = asyncio.create_task(runner.run())

    # echo_gain & chunk_ms validated before spawning server_task

    # Per-phase mutable receiver state
    phase_state: dict[str, Any] = {}
    wire_ack_q: asyncio.Queue[int] = asyncio.Queue()
    t2_done = asyncio.Event()
    recv_done = asyncio.Event()
    phase_results: list[dict[str, Any]] = []
    switches: list[dict[str, Any]] = []

    def _init_phase(sr: int) -> None:
        delay_samples = sr * echo_delay_ms // 1000
        t2_done.clear()
        phase_state.clear()
        phase_state.update(
            {
                "sr": sr,
                "t1_first_audio_t": None,
                "last_t1_audio_t": None,
                "t2_speech_start_t": None,
                "acoustic_inter_t": None,
                "false_bargein_count": 0,
                "acoustic_inter_count": 0,
                "speaker_muted": False,
                "turn1_stt_text": None,
                "turn1_audio_bytes": 0,
                "turn1_bleed_after_ack": 0,
                "turn2_stt_final_t": None,
                "turn2_stt_text": None,
                "turn2_first_audio_t": None,
                "turn2_audio_bytes": 0,
                "turn2_audio_frames": 0,
                "last_t2_audio_t": None,
                "in_turn2_phase": False,
                "echo_buf": collections.deque([0.0] * delay_samples),
                "echo_pending": collections.deque(),
                "active": True,
            }
        )

    try:
        await asyncio.wait_for(ready.wait(), timeout=10.0)
        async with websockets.connect(f"ws://127.0.0.1:{port}", max_size=None) as ws:
            async def receiver():
                try:
                    async for msg in ws:
                        now = time.perf_counter()
                        if isinstance(msg, (bytes, bytearray, memoryview)):
                            if not phase_state.get("active"):
                                continue
                            try:
                                raw_bytes = memoryview(msg).cast("B").tobytes()
                            except (BufferError, TypeError, ValueError):
                                continue
                            if not phase_state["in_turn2_phase"]:
                                if not phase_state["speaker_muted"]:
                                    even_bytes = raw_bytes[:-1] if len(raw_bytes) % 2 else raw_bytes
                                    if even_bytes:
                                        samples = np.frombuffer(even_bytes, dtype=np.int16).astype(np.float32)
                                        phase_state["echo_pending"].extend(samples.tolist())
                                if phase_state["t1_first_audio_t"] is None:
                                    phase_state["t1_first_audio_t"] = now
                                phase_state["last_t1_audio_t"] = now
                                phase_state["turn1_audio_bytes"] += len(raw_bytes)
                                if phase_state["acoustic_inter_t"] is not None:
                                    phase_state["turn1_bleed_after_ack"] += len(raw_bytes)
                            else:
                                if phase_state["turn2_first_audio_t"] is None:
                                    phase_state["turn2_first_audio_t"] = now
                                phase_state["last_t2_audio_t"] = now
                                phase_state["turn2_audio_bytes"] += len(raw_bytes)
                                phase_state["turn2_audio_frames"] += 1
                                t2_done.set()
                        else:
                            try:
                                ev = json.loads(msg)
                            except (json.JSONDecodeError, TypeError):
                                continue
                            if not isinstance(ev, Mapping):
                                continue
                            et = ev.get("type")
                            if et == "wire.config":
                                sr_ack = ev.get("sample_rate")
                                if isinstance(sr_ack, int) and not isinstance(sr_ack, bool) and sr_ack > 0:
                                    await wire_ack_q.put(sr_ack)
                            elif et == "stt.final" and phase_state.get("active"):
                                txt = ev.get("text")
                                if not phase_state["in_turn2_phase"] and phase_state["turn1_stt_text"] is None and phase_state["t2_speech_start_t"] is None:
                                    phase_state["turn1_stt_text"] = txt
                                elif phase_state["t2_speech_start_t"] is not None:
                                    phase_state["in_turn2_phase"] = True
                                    phase_state["turn2_stt_text"] = txt
                                    if phase_state["turn2_stt_final_t"] is None:
                                        phase_state["turn2_stt_final_t"] = now
                            elif et == "interrupted" and phase_state.get("active"):
                                if ev.get("source") == "acoustic":
                                    if phase_state["t2_speech_start_t"] is None:
                                        phase_state["false_bargein_count"] += 1
                                    else:
                                        phase_state["acoustic_inter_count"] += 1
                                        if phase_state["acoustic_inter_t"] is None:
                                            phase_state["acoustic_inter_t"] = now
                                        phase_state["speaker_muted"] = True
                                        phase_state["echo_pending"].clear()
                except websockets.ConnectionClosed:
                    pass
                finally:
                    recv_done.set()

            recv_task = asyncio.create_task(receiver())

            try:
                for idx, sr in enumerate(phases):
                    if recv_task.done():
                        break
                    if idx > 0:
                        phase_state["active"] = False
                        # Brief drain so previous turn's trailing packets settle cleanly
                        await asyncio.sleep(0.35)
                        if recv_task.done():
                            break
                        try:
                            sw = await _switch_wire_sr(ws, sr, wire_ack_q, ec_proc, recv_done=recv_done)
                        except (websockets.ConnectionClosed, asyncio.TimeoutError):
                            break
                        switches.append(sw)

                    _init_phase(sr)
                    _reset_bucket(erle_bucket)
                    frames_before = ec_proc.frames
                    level_gated_before = ec_proc.level_gated
                    unlocked_before = ec_proc.level_unlocked_frames
                    suppressed_before = ec_proc.suppressed
                    copies_before = ec_proc.guard.copies

                    clip1 = _clip_for_wire_sr(clip1_16k, sr)
                    clip2 = _clip_for_wire_sr(clip2_16k, sr) if clip2_16k is not None else None
                    chunk_samples = sr * chunk_ms // 1000

                    c1_pos = 0
                    c2_pos = 0
                    c2_active = False
                    tick = 0
                    t_start = time.perf_counter()

                    while True:
                        if recv_task.done():
                            break
                        target = t_start + tick * (chunk_ms / 1000.0)
                        dt = target - time.perf_counter()
                        if dt > 0:
                            await asyncio.sleep(dt)
                        tick += 1

                        # 1. Near-end mic signal
                        mic = np.zeros(chunk_samples, dtype=np.float32)
                        if c1_pos < len(clip1):
                            seg = clip1[c1_pos : c1_pos + chunk_samples]
                            mic[: len(seg)] += seg
                            c1_pos += len(seg)
                        elif clip2 is not None and phase_state["t1_first_audio_t"] is not None:
                            if not c2_active and (time.perf_counter() - phase_state["t1_first_audio_t"]) >= bargein_after_tts_s:
                                c2_active = True
                                phase_state["t2_speech_start_t"] = time.perf_counter()
                                phase_state["pre_bargein_erle_db"] = _erle_db(erle_bucket)
                            if c2_active and c2_pos < len(clip2):
                                seg = clip2[c2_pos : c2_pos + chunk_samples]
                                mic[: len(seg)] += seg
                                c2_pos += len(seg)

                        # 2. Simulated linear acoustic echo at current wire sample rate
                        echo_buf = phase_state["echo_buf"]
                        echo_pending = phase_state["echo_pending"]
                        if not phase_state["speaker_muted"]:
                            echo_chunk = np.zeros(chunk_samples, dtype=np.float32)
                            for i in range(chunk_samples):
                                spk = echo_pending.popleft() if echo_pending else 0.0
                                echo_buf.append(spk)
                                echo_chunk[i] = echo_buf.popleft() * echo_gain
                            mic = mic + echo_chunk

                        pcm = np.clip(np.round(mic), -32768, 32767).astype(np.int16).tobytes()
                        try:
                            await ws.send(pcm)
                        except websockets.ConnectionClosed:
                            break

                        # 3. Phase stop condition
                        if clip2 is None:
                            if (
                                phase_state["t1_first_audio_t"] is not None
                                and phase_state["last_t1_audio_t"] is not None
                                and not echo_pending
                                and (time.perf_counter() - phase_state["last_t1_audio_t"]) >= 0.8
                            ):
                                break
                            if tick * chunk_ms >= 14000:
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
                                # Wait for Turn 2 TTS playback to finish before switching wire rate
                                idle_deadline = time.perf_counter() + 15.0
                                while not recv_done.is_set() and time.perf_counter() < idle_deadline:
                                    last_t2 = phase_state["last_t2_audio_t"]
                                    if last_t2 is not None and (time.perf_counter() - last_t2) >= 0.65:
                                        break
                                    await asyncio.sleep(0.05)
                                break
                            if tick * chunk_ms >= 16000:
                                break

                    phase_state["active"] = False
                    leading_ms = _leading_silence_ms(clip2, sr, chunk_ms) if clip2 is not None else 0.0
                    detect_ms = (
                        round(max(0.0, (phase_state["acoustic_inter_t"] - phase_state["t2_speech_start_t"]) * 1000.0), 2)
                        if (phase_state["acoustic_inter_t"] is not None and phase_state["t2_speech_start_t"] is not None)
                        else None
                    )
                    detect_from_onset_ms = round(detect_ms - leading_ms, 2) if detect_ms is not None else None
                    t2_v2v_ms = (
                        round(max(0.0, (phase_state["turn2_first_audio_t"] - phase_state["turn2_stt_final_t"]) * 1000.0), 2)
                        if (phase_state["turn2_first_audio_t"] is not None and phase_state["turn2_stt_final_t"] is not None)
                        else None
                    )
                    erle_val = phase_state.get("pre_bargein_erle_db") if clip2 is not None else _erle_db(erle_bucket)

                    if clip2 is None:
                        p_ok = (
                            phase_state["turn1_audio_bytes"] > 0
                            and phase_state["false_bargein_count"] == 0
                            and phase_state["acoustic_inter_count"] == 0
                            and phase_state["turn2_stt_text"] is None
                            and (ec_proc.guard.copies - copies_before) >= 1
                            and (erle_val is not None and erle_val >= 15.0)
                        )
                    else:
                        p_ok = (
                            phase_state["turn1_audio_bytes"] > 0
                            and phase_state["false_bargein_count"] == 0
                            and phase_state["acoustic_inter_count"] >= 1
                            and (detect_from_onset_ms is not None and 50.0 <= detect_from_onset_ms < 800.0)
                            and phase_state["turn1_bleed_after_ack"] == 0
                            and bool(phase_state["turn2_stt_text"])
                            and "lagos" in (phase_state["turn2_stt_text"] or "").lower()
                            and phase_state["turn2_audio_bytes"] > 0
                            and (t2_v2v_ms is not None and 0.0 <= t2_v2v_ms < 1000.0)
                        )

                    phase_results.append(
                        {
                            "phase_index": idx,
                            "wire_sample_rate": sr,
                            "ok": p_ok,
                            "turn1_stt_text": phase_state["turn1_stt_text"],
                            "turn1_audio_bytes": phase_state["turn1_audio_bytes"],
                            "false_bargein_count": phase_state["false_bargein_count"],
                            "acoustic_bargein_count": phase_state["acoustic_inter_count"],
                            "acoustic_bargein_from_onset_ms": detect_from_onset_ms,
                            "turn1_bleed_after_ack_bytes": phase_state["turn1_bleed_after_ack"],
                            "turn2_stt_text": phase_state["turn2_stt_text"],
                            "turn2_stt_final_to_first_ws_audio_ms": t2_v2v_ms,
                            "turn2_audio_bytes": phase_state["turn2_audio_bytes"],
                            "erle_db": erle_val,
                            "erle_active_frames": int(erle_bucket["in_frames"]),
                            "aec_converged": bool(ec_proc._aec_converged),
                            "last_echo_lag_ms": None if ec_proc.last_lag is None else round(ec_proc.last_lag / 16.0, 2),
                            "ec_delta": {
                                "frames": ec_proc.frames - frames_before,
                                "level_gated": ec_proc.level_gated - level_gated_before,
                                "level_unlocked": ec_proc.level_unlocked_frames - unlocked_before,
                                "suppressed": ec_proc.suppressed - suppressed_before,
                                "fg_copies": ec_proc.guard.copies - copies_before,
                            },
                        }
                    )
                if recv_task.done() and not recv_task.cancelled() and recv_task.exception() is not None:
                    raise recv_task.exception()
            finally:
                if not recv_task.done():
                    recv_task.cancel()
                await asyncio.gather(recv_task, return_exceptions=True)
    finally:
        try:
            await worker.queue_frame(EndFrame())
            await asyncio.wait_for(server_task, timeout=10.0)
        except BaseException:
            server_task.cancel()
            await asyncio.gather(server_task, return_exceptions=True)

    switches_ok = all(
        sw["acked_sr"] == sw["requested_sr"]
        and sw["aec_converged_after_switch"] is False
        and sw["last_lag_after_switch"] is None
        for sw in switches
    )
    return {
        "name": name,
        "ok": bool(switches_ok and all(p["ok"] for p in phase_results)),
        "single_websocket_zero_reconnects": True,
        "phases_requested": phases,
        "switches_ok": switches_ok,
        "switches": switches,
        "phases": phase_results,
    }


async def main() -> None:
    os.environ["VS_VAD"] = "silero"
    os.environ["VS_WHISPER_STT"] = "faster"
    os.environ["VS_WHISPER_MODEL"] = "tiny.en"
    os.environ["VS_WHISPER_LLM"] = "llama"
    os.environ["VS_WHISPER_TTS"] = "piper"
    for k in [k for k in os.environ if k.startswith(("VS_ECHO_", "VS_ACOUSTIC_"))]:
        del os.environ[k]

    clip1_path = ROOT / "fixtures/audio/probe_clip_24k.pcm"
    clip2_path = ROOT / "fixtures/audio/synth_pause_clip_24k.pcm"
    if not clip1_path.is_file() or not clip2_path.is_file():
        print(f"Missing fixtures: {clip1_path} / {clip2_path}", file=sys.stderr)
        sys.exit(2)

    preload = wl.preload_models(parallel=True, warmup=True)
    clip1 = _load_clip_16k_f32(clip1_path, max_secs=3.2, pad_silence_s=1.0)
    clip2 = _load_clip_16k_f32(clip2_path, max_secs=2.4, pad_silence_s=1.0)

    phases = [16000, 8000, 16000]
    c1 = await run_case("wire_switch_echo_only_16k_8k_16k", clip1, None, phases)
    c2 = await run_case("wire_switch_acoustic_bargein_16k_8k_16k", clip1, clip2, phases)
    cases = [dict(c) if isinstance(c, Mapping) else c for c in (c1, c2)]
    all_ok = bool(cases) and all(isinstance(c, Mapping) and c.get("ok") is True for c in cases)

    result = {
        "label": (
            "MEASURED LOCAL: real local CPU models (Silero VAD, faster-whisper tiny.en, llama.cpp, "
            "Piper TTS, MDF EchoCancelIn) + real 8 kHz <-> 16 kHz PCM16 wire resampling over a single "
            "live 127.0.0.1 WebSocket with simulated linear -12 dB / 40 ms acoustic echo coupling "
            "(not a real room/speaker/mic or cellular radio link)."
        ),
        "resampler_backend": RESAMPLER_BACKEND,
        "preload": preload,
        "fallbacks": dict(wl.FALLBACKS),
        "ok": all_ok,
        "cases": cases,
    }
    out_path = ROOT / "probe-results/pipecat_ws_wire_switch_hands_free_cycle472.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(result, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(json.dumps(result, indent=2, allow_nan=False))
    if not result["ok"]:
        sys.exit(1)


if __name__ == "__main__":
    asyncio.run(main())
