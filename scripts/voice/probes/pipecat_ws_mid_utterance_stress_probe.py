"""Live hands-free mid-utterance wire.config stress probe (RT60=400 ms reverb, 4G jitter/drop, rapid 16k->8k->16k).

Exercises in-place wire.config rate switching WHILE Piper TTS is actively streaming over a
single live --hands-free --real-local WebSocket session (zero reconnects, zero explicit client
JSON bargein frames) under three realistic stress profiles:
  1. reverb_400ms_16k_to_8k_bargein:
     16 kHz -> 8 kHz mid-utterance switch under -12 dB / 40 ms + RT60=400 ms exponential room
     reverb echo coupling, followed by acoustic barge-in in the 8 kHz tail and Turn-2 at 8 kHz.
  2. phone_4g_reverb_16k_to_8k_bargein:
     16 kHz -> 8 kHz mid-utterance switch under RT60=400 ms room reverb AND simulated 4G uplink
     jitter (40 ms +/- 15 ms one-way, 2% audio frame drop), followed by acoustic barge-in + Turn-2.
  3. rapid_back_to_back_16k_8k_16k_bargein:
     Rapid back-to-back mid-utterance switching (16 kHz -> 8 kHz -> 16 kHz) during a SINGLE active
     Piper TTS utterance under RT60=400 ms reverb, followed by acoustic barge-in in the final
     16 kHz tail and Turn-2 at 16 kHz.

Honest scope: real local CPU models (Silero VAD, faster-whisper tiny.en, llama.cpp Qwen2.5-0.5B,
Piper en_US-lessac-low, MDF EchoCancelIn), real soxr 8 kHz <-> 16 kHz wire resampling, live
127.0.0.1 WebSocket loopback, and deterministically simulated RT60=400 ms exponential RIR echo +
4G uplink jitter/drop (not a real room/speaker/mic or cellular RF link).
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
from typing import Any

import numpy as np
import websockets

_ROOT = Path(__file__).resolve().parents[3]
_PIPECAT_DIR = _ROOT / "server" / "pipecat"
_SPEAK_STATE_DIR = _ROOT / "server" / "speak_state"
_WHISPER_LOOP_DIR = _ROOT / "server" / "whisper_loop"
for _d in (_PIPECAT_DIR, _SPEAK_STATE_DIR, _WHISPER_LOOP_DIR):
    if str(_d) not in sys.path:
        sys.path.insert(0, str(_d))

from pipecat.frames.frames import EndFrame, InputAudioRawFrame  # noqa: E402
from pipecat.pipeline.runner import WorkerRunner  # noqa: E402
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor  # noqa: E402

from ws_server import (  # noqa: E402
    build_ws_worker,
    preload_ws_local_models,
    resample_pcm16_mono,
)


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _has_control_chars(value: str) -> bool:
    return any(ord(ch) < 32 or ord(ch) == 127 for ch in value)


def _validate_pos_int(name: str, value: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0 or value > sys.maxsize:
        raise ValueError(f"{name} must be a positive int <= sys.maxsize, got {value!r}")
    return value


def _validate_nonneg_int(name: str, value: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0 or value > sys.maxsize:
        raise ValueError(f"{name} must be a non-negative int <= sys.maxsize, got {value!r}")
    return value


def _validate_finite(
    name: str,
    value: float,
    *,
    min_val: float | None = None,
    strict_min: bool = False,
    max_val: float | None = None,
) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite number, got {value!r}")
    try:
        v = float(value)
    except OverflowError as exc:
        raise ValueError(f"{name} must be a finite number, got {value!r}") from exc
    if not math.isfinite(v):
        raise ValueError(f"{name} must be a finite number, got {value!r}")
    if min_val is not None:
        if strict_min and v <= min_val:
            raise ValueError(f"{name} must be > {min_val}, got {value!r}")
        if not strict_min and v < min_val:
            raise ValueError(f"{name} must be >= {min_val}, got {value!r}")
    if max_val is not None and v > max_val:
        raise ValueError(f"{name} must be <= {max_val}, got {value!r}")
    return v


def _validate_clip(name: str, clip: np.ndarray) -> np.ndarray:
    arr = np.asarray(clip, dtype=np.float32)
    if arr.ndim != 1 or arr.size == 0:
        raise ValueError(f"{name} must be a non-empty 1D audio array")
    if not np.all(np.isfinite(arr)):
        raise ValueError(f"{name} contains non-finite samples")
    return arr


def _load_clip_16k_f32(pcm24k_path: Path, max_secs: float = 3.2, pad_silence_s: float = 1.0) -> np.ndarray:
    _validate_finite("max_secs", max_secs, min_val=0.0, strict_min=True)
    _validate_finite("pad_silence_s", pad_silence_s, min_val=0.0)
    raw24 = pcm24k_path.read_bytes()
    if len(raw24) % 2:
        raw24 = raw24[:-1]
    if not raw24:
        raise ValueError(f"clip {pcm24k_path} is empty")
    try:
        max_samples_f = 16000 * float(max_secs)
        pad_samples_f = 16000 * float(pad_silence_s)
    except OverflowError as exc:
        raise ValueError(f"clip duration parameters overflow finite bounds for {pcm24k_path}") from exc
    if not (math.isfinite(max_samples_f) and math.isfinite(pad_samples_f)):
        raise ValueError(f"clip duration parameters overflow finite bounds for {pcm24k_path}")
    raw16 = resample_pcm16_mono(raw24, 24000, 16000)
    if len(raw16) % 2:
        raw16 = raw16[:-1]
    if not raw16:
        raise ValueError(f"resampled clip {pcm24k_path} is empty")
    samples = np.frombuffer(raw16, dtype=np.int16).astype(np.float32)
    samples = samples[: int(max_samples_f)]
    if samples.size == 0:
        raise ValueError(f"clip {pcm24k_path} produced empty slice for max_secs={max_secs}")
    if pad_silence_s > 0:
        samples = np.concatenate([samples, np.zeros(int(pad_samples_f), dtype=np.float32)])
    return samples


def _leading_silence_ms(clip: np.ndarray, sr: int, chunk_ms: int = 20) -> float:
    _validate_pos_int("sr", sr)
    _validate_pos_int("chunk_ms", chunk_ms)
    arr = np.asarray(clip, dtype=np.float32)
    if arr.size > 0 and not np.all(np.isfinite(arr)):
        raise ValueError("clip contains non-finite samples")
    chunk_samples = max(1, sr * chunk_ms // 1000)
    for off in range(0, len(arr), chunk_samples):
        frame = arr[off : off + chunk_samples]
        if len(frame) and float(np.sqrt(np.mean(frame * frame))) >= 300.0:
            return round(off * 1000.0 / sr, 2)
    return 0.0


def _clip_for_wire_sr(clip_16k: np.ndarray, wire_sr: int) -> np.ndarray:
    _validate_pos_int("wire_sr", wire_sr)
    arr = np.asarray(clip_16k, dtype=np.float32)
    if arr.size == 0:
        return np.zeros(0, dtype=np.float32)
    if not np.all(np.isfinite(arr)):
        raise ValueError("clip_16k contains non-finite samples")
    if wire_sr == 16000:
        return arr
    raw = np.clip(np.round(arr), -32768, 32767).astype(np.int16).tobytes()
    out = resample_pcm16_mono(raw, 16000, wire_sr)
    if len(out) % 2:
        out = out[:-1]
    return np.frombuffer(out, dtype=np.int16).astype(np.float32)


def build_reverb_rir(sr: int, rt60_ms: float, seed: int = 77) -> np.ndarray:
    _validate_pos_int("sr", sr)
    _validate_finite("rt60_ms", rt60_ms, min_val=0.0)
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


class StreamingEchoPath:
    """Causal sample-accurate delay + FIR (RIR) echo simulator at wire sample rate."""

    def __init__(self, sr: int, echo_db: float, delay_ms: float, rt60_ms: float, seed: int = 77) -> None:
        _validate_pos_int("sr", sr)
        _validate_finite("echo_db", echo_db)
        _validate_finite("delay_ms", delay_ms, min_val=0.0)
        _validate_finite("rt60_ms", rt60_ms, min_val=0.0)
        if isinstance(seed, bool) or not isinstance(seed, int) or seed < 0:
            raise ValueError(f"seed must be a non-negative int, got {seed!r}")
        self.sr = sr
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
        if arr.size == 0:
            return np.zeros(0, dtype=np.float32)
        if not np.all(np.isfinite(arr)):
            raise ValueError("speaker_chunk contains non-finite samples")
        delayed = np.empty(len(arr), dtype=np.float32)
        if self.delay_samples > 0:
            for i, s in enumerate(arr):
                self._delay_buf.append(float(s))
                delayed[i] = self._delay_buf.popleft()
        else:
            delayed[:] = arr

        if len(self.rir) == 1:
            return (delayed * (self.gain * float(self.rir[0]))).astype(np.float32)

        x = np.concatenate([self._hist, delayed])
        y = np.convolve(x, self.rir, mode="valid")
        self._hist = x[-(len(self.rir) - 1) :].copy()
        return (y * self.gain).astype(np.float32)


class _ErleTap(FrameProcessor):
    def __init__(self, ref: Any, bucket: dict[str, float], key: str, **kwargs):
        super().__init__(**kwargs)
        self._ref = ref
        self._bucket = bucket
        self._key = key

    async def process_frame(self, frame: Any, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, InputAudioRawFrame) and frame.audio and self._ref.clock() < self._ref.play_end:
            usable = len(frame.audio) - (len(frame.audio) % 2)
            if usable > 0:
                arr = np.frombuffer(frame.audio[:usable], dtype=np.int16).astype(np.float64)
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


async def run_stress_case(
    name: str,
    start_sr: int,
    switch_schedule: list[tuple[float, int]],
    clip1_16k: np.ndarray,
    clip2_16k: np.ndarray,
    bargein_after_last_switch_s: float = 0.40,
    echo_db: float = -12.0,
    echo_delay_ms: float = 40.0,
    rt60_ms: float = 400.0,
    one_way_ms: float = 0.0,
    jitter_ms: float = 0.0,
    loss_pct: float = 0.0,
    seed: int = 474,
) -> dict[str, Any]:
    if not isinstance(name, str) or not name.strip():
        raise ValueError(f"name must be a non-empty string, got {name!r}")
    if _has_control_chars(name):
        raise ValueError(f"name must not contain control characters, got {name!r}")
    _validate_nonneg_int("seed", seed)
    _validate_pos_int("start_sr", start_sr)
    for idx, (delay_s, target_sr) in enumerate(switch_schedule):
        _validate_finite(f"switch_schedule[{idx}].delay_s", delay_s, min_val=0.0)
        _validate_pos_int(f"switch_schedule[{idx}].target_sr", target_sr)
    clip1_16k = _validate_clip("clip1_16k", clip1_16k)
    clip2_16k = _validate_clip("clip2_16k", clip2_16k)
    _validate_finite("bargein_after_last_switch_s", bargein_after_last_switch_s, min_val=0.0)
    _validate_finite("echo_db", echo_db)
    _validate_finite("echo_delay_ms", echo_delay_ms, min_val=0.0)
    _validate_finite("rt60_ms", rt60_ms, min_val=0.0)
    _validate_finite("one_way_ms", one_way_ms, min_val=0.0)
    _validate_finite("jitter_ms", jitter_ms, min_val=0.0)
    _validate_finite("loss_pct", loss_pct, min_val=0.0, max_val=100.0)
    chunk_ms = 20
    for _sr in [start_sr, *(target_sr for _d, target_sr in switch_schedule)]:
        if _sr * chunk_ms // 1000 <= 0:
            raise ValueError(f"wire sample rate {_sr!r} yields invalid {chunk_ms} ms chunk size")
    try:
        _echo_gain_f = 10.0 ** (float(echo_db) / 20.0)
        _echo_delay_f = float(echo_delay_ms) / 1000.0
        _rir_len_f = float(rt60_ms) / 1000.0
    except OverflowError as exc:
        raise ValueError("echo parameters overflow finite bounds") from exc
    if not (math.isfinite(_echo_gain_f) and math.isfinite(_echo_delay_f) and math.isfinite(_rir_len_f)):
        raise ValueError("echo parameters overflow finite bounds")
    port = _free_port()
    rng = random.Random(seed)
    events: list[dict[str, Any]] = []

    transport, pipeline, worker = build_ws_worker(
        host="127.0.0.1",
        port=port,
        mode="pipecat",
        audio_in_sample_rate=start_sr,
        audio_out_sample_rate=start_sr,
        pipeline_sample_rate=16000,
        use_real_local=True,
        hands_free=True,
        emit=events.append,
        forward_speak_events=True,
    )
    ec_proc = next((p for p in pipeline._processors if type(p).__name__ == "EchoCancelIn"), None)
    assert ec_proc is not None, "hands_free=True must attach EchoCancelIn"
    erle_bucket = _attach_erle_taps(pipeline, ec_proc)

    ready = asyncio.Event()

    @transport.event_handler("on_websocket_ready")
    async def _on_ready(_t):
        ready.set()

    runner = WorkerRunner(handle_sigint=False)
    await runner.add_workers(worker)
    server_task = asyncio.create_task(runner.run())
    await asyncio.wait_for(ready.wait(), timeout=10.0)

    chunk_ms = 20
    final_sr = switch_schedule[-1][1] if switch_schedule else start_sr
    clip1 = _clip_for_wire_sr(clip1_16k, start_sr)
    clip2 = _clip_for_wire_sr(clip2_16k, final_sr)
    lead_sil_ms = _leading_silence_ms(clip2, final_sr, chunk_ms)

    # Track per-segment audio counts: segment 0 = initial, segment k = after switch k
    segments: list[dict[str, Any]] = [
        {"sample_rate": start_sr, "frames": 0, "bytes": 0, "sample_frame_sizes": []}
    ]
    switches: list[dict[str, Any]] = []

    st: dict[str, Any] = {
        "cur_sr": start_sr,
        "seg_idx": 0,
        "next_switch_idx": 0,
        "wire_config_pending": False,
        "pending_switch_sent_t": None,
        "last_switch_ack_t": None,
        "dropped_pending_bytes": 0,
        "t1_first_audio_t": None,
        "last_t1_audio_t": None,
        "speaker_muted": False,
        "in_turn2_phase": False,
        "echo_pending": collections.deque(),
        "echo_path": StreamingEchoPath(start_sr, echo_db, echo_delay_ms, rt60_ms, seed=seed),
        "false_bargeins": 0,
        "acoustic_inter_t": None,
        "turn1_bleed_after_ack": 0,
        "t2_speech_start_t": None,
        "post_switch_erle_db": None,
        "t2_stt_final_t": None,
        "t2_stt_text": "",
        "turn2_first_audio_t": None,
        "turn2_audio_bytes": 0,
        "turn2_audio_frames": 0,
        "uplink_frames_sent": 0,
        "uplink_frames_dropped": 0,
        "uplink_jitter_delays_ms": [],
    }
    t2_done = asyncio.Event()
    switch_ack_ev = asyncio.Event()

    # Ordered jitter queue for uplink PCM frames (simulating 4G uplink jitter/drop while keeping TCP WS order)
    uplink_q: asyncio.Queue[tuple[float, bytes | None]] = asyncio.Queue()

    async def _run_client() -> None:
        uri = f"ws://127.0.0.1:{port}"
        async with websockets.connect(uri, max_size=None) as ws:

            async def _uplink_sender():
                while True:
                    deliver_at, payload = await uplink_q.get()
                    try:
                        if payload is None:
                            return
                        delay = deliver_at - time.perf_counter()
                        if delay > 0:
                            await asyncio.sleep(delay)
                        try:
                            await ws.send(payload)
                        except websockets.ConnectionClosed:
                            return
                        st["uplink_frames_sent"] += 1
                    finally:
                        uplink_q.task_done()

            recv_done = asyncio.Event()

            async def _recv():
                try:
                    async for msg in ws:
                        now = time.perf_counter()
                        if isinstance(msg, (bytes, bytearray, memoryview)):
                            try:
                                raw_bytes = memoryview(msg).cast("B").tobytes()
                            except (BufferError, TypeError, ValueError):
                                continue
                            even_bytes = raw_bytes[: len(raw_bytes) & ~1]
                            if st["wire_config_pending"]:
                                st["dropped_pending_bytes"] += len(raw_bytes)
                                continue
                            if not st["in_turn2_phase"]:
                                if not st["speaker_muted"]:
                                    if even_bytes:
                                        samples = np.frombuffer(even_bytes, dtype=np.int16).astype(np.float32)
                                        st["echo_pending"].extend(samples.tolist())
                                if st["t1_first_audio_t"] is None:
                                    st["t1_first_audio_t"] = now
                                st["last_t1_audio_t"] = now
                                seg = segments[st["seg_idx"]]
                                seg["frames"] += 1
                                seg["bytes"] += len(raw_bytes)
                                if len(seg["sample_frame_sizes"]) < 8:
                                    seg["sample_frame_sizes"].append(len(raw_bytes))
                                if st["acoustic_inter_t"] is not None:
                                    st["turn1_bleed_after_ack"] += len(raw_bytes)
                            else:
                                if st["turn2_first_audio_t"] is None:
                                    st["turn2_first_audio_t"] = now
                                st["turn2_audio_bytes"] += len(raw_bytes)
                                st["turn2_audio_frames"] += 1
                                t2_done.set()
                        else:
                            try:
                                ev = json.loads(msg)
                            except (json.JSONDecodeError, TypeError):
                                continue
                            if not isinstance(ev, Mapping):
                                continue
                            etype = ev.get("type")
                            if etype == "wire.config":
                                sr_ack = ev.get("sample_rate")
                                if not (isinstance(sr_ack, int) and not isinstance(sr_ack, bool) and sr_ack > 0):
                                    continue
                                new_sr = sr_ack
                                ack_ms = (
                                    round(max(0.0, (now - st["pending_switch_sent_t"]) * 1000.0), 2)
                                    if st["pending_switch_sent_t"] is not None
                                    else None
                                )
                                switches.append({
                                    "from_sr": st["cur_sr"],
                                    "to_sr": new_sr,
                                    "ack_ms": ack_ms,
                                })
                                st["cur_sr"] = new_sr
                                st["seg_idx"] += 1
                                segments.append({
                                    "sample_rate": new_sr,
                                    "frames": 0,
                                    "bytes": 0,
                                    "sample_frame_sizes": [],
                                })
                                st["wire_config_pending"] = False
                                st["last_switch_ack_t"] = now
                                st["echo_pending"].clear()
                                st["echo_path"] = StreamingEchoPath(
                                    new_sr, echo_db, echo_delay_ms, rt60_ms, seed=seed + st["seg_idx"]
                                )
                                _reset_bucket(erle_bucket)
                                switch_ack_ev.set()
                            elif etype == "interrupted":
                                if st["t2_speech_start_t"] is None:
                                    st["false_bargeins"] += 1
                                elif st["acoustic_inter_t"] is None:
                                    st["acoustic_inter_t"] = now
                                    st["speaker_muted"] = True
                                    st["echo_pending"].clear()
                            elif etype == "stt.final":
                                if st["t2_speech_start_t"] is not None and st["t2_stt_final_t"] is None:
                                    st["in_turn2_phase"] = True
                                    st["t2_stt_final_t"] = now
                                    st["t2_stt_text"] = str(ev.get("text", ""))
                except websockets.ConnectionClosed:
                    pass
                finally:
                    recv_done.set()

            recv_task = asyncio.create_task(_recv())
            sender_task = asyncio.create_task(_uplink_sender())

            c1_pos = 0
            c2_pos = 0
            c2_active = False
            start_t = time.perf_counter()
            tick = 0
            max_dur_s = 22.0

            try:
                while (time.perf_counter() - start_t) < max_dur_s:
                    if recv_task.done() or sender_task.done():
                        break
                    if t2_done.is_set() and st["turn2_audio_frames"] >= 5:
                        break

                    now = time.perf_counter()
                    # Check if next scheduled mid-utterance wire.config switch should fire
                    if (
                        not st["wire_config_pending"]
                        and st["next_switch_idx"] < len(switch_schedule)
                        and st["t1_first_audio_t"] is not None
                    ):
                        wait_s, target_sr = switch_schedule[st["next_switch_idx"]]
                        ref_t = (
                            st["t1_first_audio_t"]
                            if st["next_switch_idx"] == 0
                            else st["last_switch_ack_t"]
                        )
                        cur_seg_frames = segments[st["seg_idx"]]["frames"]
                        if ref_t is not None and (now - ref_t) >= wait_s and cur_seg_frames >= 3:
                            # Drain any in-flight uplink PCM frames before changing wire rate
                            await uplink_q.join()
                            st["wire_config_pending"] = True
                            st["pending_switch_sent_t"] = time.perf_counter()
                            st["next_switch_idx"] += 1
                            switch_ack_ev.clear()
                            try:
                                await ws.send(json.dumps({"type": "wire.config", "sample_rate": target_sr}))
                            except websockets.ConnectionClosed:
                                break
                            if not switch_ack_ev.is_set() and not recv_done.is_set():
                                ack_wait = asyncio.create_task(switch_ack_ev.wait())
                                rd_wait = asyncio.create_task(recv_done.wait())
                                try:
                                    await asyncio.wait(
                                        {ack_wait, rd_wait},
                                        timeout=5.0,
                                        return_when=asyncio.FIRST_COMPLETED,
                                    )
                                finally:
                                    for wt in (ack_wait, rd_wait):
                                        if not wt.done():
                                            wt.cancel()
                                    await asyncio.gather(ack_wait, rd_wait, return_exceptions=True)
                            if recv_done.is_set() and not switch_ack_ev.is_set():
                                break
                            if not switch_ack_ev.is_set():
                                raise asyncio.TimeoutError("timed out waiting for wire.config ack")
                            continue

                    cur_sr = st["cur_sr"]
                    chunk_samples = cur_sr * chunk_ms // 1000
                    mic = np.zeros(chunk_samples, dtype=np.float32)

                    if c1_pos < len(clip1):
                        seg = clip1[c1_pos : c1_pos + chunk_samples]
                        mic[: len(seg)] += seg
                        c1_pos += len(seg)
                    elif (
                        st["next_switch_idx"] == len(switch_schedule)
                        and not st["wire_config_pending"]
                        and st["last_switch_ack_t"] is not None
                        and segments[st["seg_idx"]]["frames"] >= 5
                    ):
                        if not c2_active and (time.perf_counter() - st["last_switch_ack_t"]) >= bargein_after_last_switch_s:
                            c2_active = True
                            st["t2_speech_start_t"] = time.perf_counter()
                            st["post_switch_erle_db"] = _erle_db(erle_bucket)
                        if c2_active and c2_pos < len(clip2):
                            seg = clip2[c2_pos : c2_pos + chunk_samples]
                            mic[: len(seg)] += seg
                            c2_pos += len(seg)

                    if not st["speaker_muted"]:
                        spk_chunk = np.zeros(chunk_samples, dtype=np.float32)
                        ep = st["echo_pending"]
                        n_avail = min(chunk_samples, len(ep))
                        for i in range(n_avail):
                            spk_chunk[i] = ep.popleft()
                        echo_chunk = st["echo_path"].process(spk_chunk)
                        mic = mic + echo_chunk

                    pcm = np.clip(np.round(mic), -32768, 32767).astype(np.int16).tobytes()

                    # Simulated 4G uplink drop + jitter (never drop during Turn-1 silence-free critical onset? No, honest uniform drop!)
                    if loss_pct > 0.0 and (rng.random() * 100.0) < loss_pct:
                        st["uplink_frames_dropped"] += 1
                    else:
                        if one_way_ms > 0.0 or jitter_ms > 0.0:
                            d_ms = max(0.0, one_way_ms + rng.uniform(-jitter_ms, jitter_ms))
                            st["uplink_jitter_delays_ms"].append(d_ms)
                            deliver_at = time.perf_counter() + (d_ms / 1000.0)
                        else:
                            deliver_at = 0.0
                        await uplink_q.put((deliver_at, pcm))

                    tick += 1
                    target_t = start_t + tick * (chunk_ms / 1000.0)
                    rem = target_t - time.perf_counter()
                    if rem > 0:
                        await asyncio.sleep(rem)

                if not sender_task.done():
                    await uplink_q.put((0.0, None))
                    await sender_task
                elif not sender_task.cancelled() and sender_task.exception() is not None:
                    raise sender_task.exception()
                if recv_task.done() and not recv_task.cancelled() and recv_task.exception() is not None:
                    raise recv_task.exception()
            finally:
                for t in (sender_task, recv_task):
                    if not t.done():
                        t.cancel()
                await asyncio.gather(sender_task, recv_task, return_exceptions=True)

    try:
        await asyncio.wait_for(_run_client(), timeout=28.0)
    finally:
        try:
            await worker.queue_frame(EndFrame())
            await asyncio.wait_for(server_task, timeout=10.0)
        except BaseException:
            server_task.cancel()
            await asyncio.gather(server_task, return_exceptions=True)

    acoustic_bargein_ms = None
    if st["acoustic_inter_t"] is not None and st["t2_speech_start_t"] is not None:
        raw_ms = (st["acoustic_inter_t"] - st["t2_speech_start_t"]) * 1000.0
        acoustic_bargein_ms = round(max(0.0, raw_ms - lead_sil_ms), 2)

    t2_v2v_ms = None
    if st["turn2_first_audio_t"] is not None and st["t2_stt_final_t"] is not None:
        t2_v2v_ms = round(max(0.0, (st["turn2_first_audio_t"] - st["t2_stt_final_t"]) * 1000.0), 2)

    # Verify every segment received frames matching its negotiated wire sample rate (40 ms = sr * 0.04 * 2 bytes)
    seg_sizes_ok = True
    for seg in segments:
        expected_b = seg["sample_rate"] * 40 // 1000 * 2  # 1280 B @ 16k, 640 B @ 8k
        if seg["frames"] < 3:
            seg_sizes_ok = False
        elif any(sz != expected_b for sz in seg["sample_frame_sizes"]):
            seg_sizes_ok = False

    ok = (
        len(switches) == len(switch_schedule)
        and seg_sizes_ok
        and st["false_bargeins"] == 0
        and acoustic_bargein_ms is not None
        and acoustic_bargein_ms < 500.0
        and st["turn1_bleed_after_ack"] == 0
        and bool(st["t2_stt_text"].strip())
        and t2_v2v_ms is not None
        and t2_v2v_ms < 1000.0
    )

    jitter_p50 = (
        round(float(np.median(st["uplink_jitter_delays_ms"])), 2)
        if st["uplink_jitter_delays_ms"]
        else 0.0
    )

    return {
        "case": name,
        "ok": ok,
        "rt60_ms": rt60_ms,
        "one_way_ms": one_way_ms,
        "jitter_ms": jitter_ms,
        "loss_pct": loss_pct,
        "uplink_frames_sent": st["uplink_frames_sent"],
        "uplink_frames_dropped": st["uplink_frames_dropped"],
        "uplink_jitter_p50_ms": jitter_p50,
        "switches": switches,
        "segments": segments,
        "seg_sizes_ok": seg_sizes_ok,
        "dropped_pending_bytes": st["dropped_pending_bytes"],
        "false_bargeins": st["false_bargeins"],
        "post_switch_erle_db": st["post_switch_erle_db"],
        "acoustic_bargein_ms": acoustic_bargein_ms,
        "turn1_bleed_after_ack_bytes": st["turn1_bleed_after_ack"],
        "turn2_stt": st["t2_stt_text"],
        "turn2_stt_final_to_first_audio_ms": t2_v2v_ms,
        "turn2_audio_frames": st["turn2_audio_frames"],
    }


async def main() -> None:
    os.environ["VS_VAD"] = "silero"
    os.environ["VS_WHISPER_STT"] = "faster"
    os.environ["VS_WHISPER_MODEL"] = "tiny.en"
    os.environ["VS_WHISPER_LLM"] = "llama"
    os.environ["VS_WHISPER_TTS"] = "piper"
    for k in [k for k in os.environ if k.startswith(("VS_ECHO_", "VS_ACOUSTIC_"))]:
        del os.environ[k]
    clip1_path = _ROOT / "fixtures/audio/probe_clip_24k.pcm"
    clip2_path = _ROOT / "fixtures/audio/synth_pause_clip_24k.pcm"
    if not clip1_path.is_file() or not clip2_path.is_file():
        print(f"Missing fixtures: {clip1_path} / {clip2_path}", file=sys.stderr)
        sys.exit(2)

    preload_t0 = time.perf_counter()
    preload_ws_local_models(parallel=True, warmup=True)
    preload_ms = round((time.perf_counter() - preload_t0) * 1000.0, 1)

    clip1_16k = _load_clip_16k_f32(clip1_path, max_secs=3.2, pad_silence_s=1.0)
    clip2_16k = _load_clip_16k_f32(clip2_path, max_secs=2.4, pad_silence_s=1.0)

    results = []
    results.append(await run_stress_case(
        name="reverb_400ms_16k_to_8k_bargein",
        start_sr=16000,
        switch_schedule=[(0.25, 8000)],
        clip1_16k=clip1_16k,
        clip2_16k=clip2_16k,
        bargein_after_last_switch_s=0.45,
        rt60_ms=400.0,
        one_way_ms=0.0,
        jitter_ms=0.0,
        loss_pct=0.0,
        seed=474,
    ))
    results.append(await run_stress_case(
        name="phone_4g_reverb_16k_to_8k_bargein",
        start_sr=16000,
        switch_schedule=[(0.25, 8000)],
        clip1_16k=clip1_16k,
        clip2_16k=clip2_16k,
        bargein_after_last_switch_s=0.45,
        rt60_ms=400.0,
        one_way_ms=40.0,
        jitter_ms=15.0,
        loss_pct=2.0,
        seed=475,
    ))
    results.append(await run_stress_case(
        name="rapid_back_to_back_16k_8k_16k_bargein",
        start_sr=16000,
        switch_schedule=[(0.20, 8000), (0.25, 16000)],
        clip1_16k=clip1_16k,
        clip2_16k=clip2_16k,
        bargein_after_last_switch_s=0.35,
        rt60_ms=400.0,
        one_way_ms=0.0,
        jitter_ms=0.0,
        loss_pct=0.0,
        seed=476,
    ))

    results = [dict(r) if isinstance(r, Mapping) else r for r in results]
    all_ok = bool(results) and all(isinstance(r, Mapping) and r.get("ok") is True for r in results)
    out = {
        "probe": "pipecat_ws_mid_utterance_stress_probe",
        "cycle": 474,
        "preload_ms": preload_ms,
        "all_ok": all_ok,
        "cases": results,
    }
    out_path = _ROOT / "probe-results" / "pipecat_ws_mid_utterance_stress_cycle474.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(out, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(json.dumps(out, indent=2, allow_nan=False))
    if not out["all_ok"]:
        sys.exit(1)


if __name__ == "__main__":
    asyncio.run(main())
