"""Mid-call network handoff (Wi-Fi <-> 3G) + non-stationary ambient noise hands-free acoustic barge-in WS stress probe.

Tests server/pipecat/ws_server.py with hands_free=True (HANDS_FREE_ECHO_DEFAULTS) and real local CPU
models (Silero VAD, faster-whisper tiny.en, llama.cpp Qwen2.5-0.5B, Piper en_US-lessac-low),
zero explicit client JSON bargein frames:

  a) handoff_wifi_to_3g_8k:
       8 kHz wire, -12 dB / 40 ms + RT60=400 ms RIR. Turn 1 on Wi-Fi (no added net delay/jitter/loss)
       -> acoustic barge-in #1 -> Turn 2. Mid-call handoff to simulated 3G (90 ms +/- 30 ms one-way
       jitter on DL and UL, 5% packet drop) when the Turn-2 reply starts -> acoustic barge-in #2 on 3G
       -> Turn 3 -> echo-only tail on 3G.
  b) handoff_3g_to_wifi_8k:
       Same echo path; Turn 1 on simulated 3G -> acoustic barge-in #1 -> handoff to Wi-Fi when the
       Turn-2 reply starts -> acoustic barge-in #2 on Wi-Fi -> Turn 3 -> echo-only tail on Wi-Fi.
  c) ambient_bursts_reverb_16k (echo_only & acoustic_bargein):
       16 kHz wire, -12 dB / 40 ms + RT60=400 ms RIR + deterministic non-stationary ambient noise on
       the mic: low-level pink/white floor plus periodic 20-40 ms clatter/tap bursts.

Scope honesty: runs on loopback 127.0.0.1 WebSocket with simulated synthetic RIR echo coupling,
deterministically simulated Wi-Fi/3G delay/jitter/packet-drop and synthetic ambient noise (not a real
room, speaker, microphone, or cellular/Wi-Fi radio link). The "handoff" is a change of the simulated
client-side network profile (delay/jitter/loss) plus the resulting echo-path lag change; no real
network interface changes. Turn 2 / Turn 3 barge-in speech uses synthetic Piper clips.
"""

from __future__ import annotations

import asyncio
import collections
import heapq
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


def _load_clip_f32(path: Path, wire_sr: int, max_secs: float, pad_silence_s: float = 1.0) -> np.ndarray:
    _validate_pos_int("wire_sr", wire_sr)
    _validate_finite("max_secs", max_secs, min_val=0.0, strict_min=True)
    _validate_finite("pad_silence_s", pad_silence_s, min_val=0.0)
    raw = path.read_bytes()
    if len(raw) % 2:
        raw = raw[:-1]
    if not raw:
        raise ValueError(f"clip {path} is empty")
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
        raise ValueError(f"clip {path} produced empty slice for max_secs={max_secs}")
    pcm = resample_pcm16_mono(clipped, src_sr, wire_sr)
    if len(pcm) % 2:
        pcm = pcm[:-1]
    if not pcm:
        raise ValueError(f"resampled clip {path} is empty")
    samples = np.frombuffer(pcm, dtype=np.int16).astype(np.float32)
    pad = np.zeros(int(pad_samples_f), dtype=np.float32)
    return np.concatenate([samples, pad])


def _leading_silence_ms(clip: np.ndarray, wire_sr: int, chunk_samples: int) -> float:
    _validate_pos_int("wire_sr", wire_sr)
    _validate_pos_int("chunk_samples", chunk_samples)
    arr = np.asarray(clip, dtype=np.float32)
    if arr.size > 0 and not np.all(np.isfinite(arr)):
        raise ValueError("clip contains non-finite samples")
    if len(arr) < chunk_samples:
        return 0.0
    for off in range(0, len(arr) - chunk_samples + 1, chunk_samples):
        rms = float(np.sqrt(np.mean(arr[off : off + chunk_samples] ** 2)))
        if rms >= 200.0:
            return round(off * 1000.0 / wire_sr, 2)
    return 0.0



VOICED_ONSET_RMS = 1000.0  # cycle 896: ~-30 dBFS; 200 RMS (leading-silence) also catches probe_clip's 220 ms breath/noise floor


def _voiced_onset_ms(clip: np.ndarray, wire_sr: int, chunk_samples: int, thr: float = VOICED_ONSET_RMS) -> float:
    """Cycle 896: offset of the first chunk whose RMS >= thr (voiced speech), 0.0 if none."""
    _validate_pos_int("wire_sr", wire_sr)
    _validate_pos_int("chunk_samples", chunk_samples)
    arr = np.asarray(clip, dtype=np.float32)
    if arr.size > 0 and not np.all(np.isfinite(arr)):
        raise ValueError("clip contains non-finite samples")
    for off in range(0, len(arr) - chunk_samples + 1, chunk_samples):
        if float(np.sqrt(np.mean(arr[off : off + chunk_samples] ** 2))) >= thr:
            return round(off * 1000.0 / wire_sr, 2)
    return 0.0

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
    def __init__(self, sr: int, echo_db: float, delay_ms: float, rt60_ms: float, seed: int = 77) -> None:
        _validate_pos_int("sr", sr)
        _validate_finite("echo_db", echo_db)
        _validate_finite("delay_ms", delay_ms, min_val=0.0)
        _validate_finite("rt60_ms", rt60_ms, min_val=0.0)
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




NET_PROFILES = {
    # one-way base delay ms, one-way jitter ms, packet loss %
    "wifi": (0.0, 0.0, 0.0),
    "3g": (90.0, 30.0, 5.0),
}


class AmbientNoise:
    """Deterministic non-stationary ambient noise: pink/white floor + periodic short clatter/tap bursts."""

    def __init__(self, sr: int, seed: int = 156, floor_rms: float = 60.0,
                 burst_period_s: float = 0.45, burst_rms_lo: float = 300.0, burst_rms_hi: float = 600.0) -> None:
        _validate_pos_int("sr", sr)
        if isinstance(seed, bool) or not isinstance(seed, int) or seed < 0:
            raise ValueError(f"seed must be a non-negative int, got {seed!r}")
        _validate_finite("floor_rms", floor_rms, min_val=0.0)
        _validate_finite("burst_period_s", burst_period_s, min_val=0.0, strict_min=True)
        _validate_finite("burst_rms_lo", burst_rms_lo, min_val=0.0)
        _validate_finite("burst_rms_hi", burst_rms_hi, min_val=float(burst_rms_lo))
        self.sr = sr
        self.rng = np.random.default_rng(seed)
        self.floor_rms = float(floor_rms)
        try:
            burst_period_f = burst_period_s * sr
        except OverflowError as exc:
            raise ValueError("burst_period_s overflows finite samples") from exc
        if not math.isfinite(burst_period_f):
            raise ValueError("burst_period_s overflows finite samples")
        self.burst_period = max(1, int(burst_period_f))
        self.lo, self.hi = float(burst_rms_lo), float(burst_rms_hi)
        self.pos = 0
        self._pink_state = np.zeros(3)
        self.bursts: list[dict] = []
        self._burst_left = 0
        self._burst_sig = np.zeros(0)
        self._next_burst = int(0.30 * sr)

    def _pink(self, n: int) -> np.ndarray:
        w = self.rng.normal(0.0, 1.0, n)
        out = np.empty(n)
        b0, b1, b2 = self._pink_state
        for i in range(n):
            b0 = 0.99765 * b0 + w[i] * 0.0990460
            b1 = 0.96300 * b1 + w[i] * 0.2965164
            b2 = 0.57000 * b2 + w[i] * 1.0526913
            out[i] = b0 + b1 + b2 + w[i] * 0.1848
        self._pink_state[:] = (b0, b1, b2)
        return out

    def chunk(self, n: int) -> np.ndarray:
        _validate_nonneg_int("n", n)
        if n == 0:
            return np.zeros(0, dtype=np.float64)
        pink = self._pink(n)
        pink *= self.floor_rms * 0.7 / (float(np.sqrt(np.mean(pink ** 2))) + 1e-9)
        white = self.rng.normal(0.0, self.floor_rms * 0.7, n)
        out = pink + white
        for i in range(n):
            gpos = self.pos + i
            if self._burst_left == 0 and gpos >= self._next_burst:
                blen = int(self.rng.uniform(0.020, 0.040) * self.sr)
                target = float(self.rng.uniform(self.lo, self.hi))
                kind = "tap" if self.rng.random() < 0.5 else "clatter"
                t = np.arange(blen) / self.sr
                if kind == "tap":
                    sig = self.rng.normal(0.0, 1.0, blen) * np.exp(-t / 0.006)
                else:
                    sig = self.rng.normal(0.0, 1.0, blen) * (0.6 + 0.4 * np.sin(2 * np.pi * 90.0 * t) ** 2)
                sig *= target / (float(np.sqrt(np.mean(sig ** 2))) + 1e-9)
                self._burst_sig = sig
                self._burst_left = blen
                self._burst_idx = 0
                self.bursts.append({"t_s": round(gpos / self.sr, 3), "len_ms": round(blen * 1000.0 / self.sr, 1),
                                    "rms": round(target, 1), "kind": kind})
                self._next_burst = gpos + self.burst_period + int(self.rng.uniform(-0.08, 0.08) * self.sr)
            if self._burst_left > 0:
                out[i] += self._burst_sig[self._burst_idx]
                self._burst_idx += 1
                self._burst_left -= 1
        self.pos += n
        return out


def _ec_stats(ec_proc) -> dict | None:
    if ec_proc is None:
        return None
    return {
        "frames": getattr(ec_proc, "frames", 0),
        "gated": getattr(ec_proc, "gated", 0),
        "level_gated": getattr(ec_proc, "level_gated", 0),
        "corr_gated": getattr(ec_proc, "corr_gated", 0),
        "last_lag_ms": round(ec_proc.last_lag * 1000.0 / 16000.0, 2) if getattr(ec_proc, "last_lag", None) is not None else None,
        "lag_jumps_blocked": getattr(ec_proc, "lag_jumps_blocked", 0),
    }


async def run_multiturn_net_case(
    profile: str,
    wire_sr: int,
    clip1: np.ndarray,
    clip2: np.ndarray,
    clip3: np.ndarray,
    start_net: str = "wifi",
    handoff_net: str | None = None,
    ambient: bool = False,
    bargein: bool = True,
    echo_db: float = -12.0,
    echo_delay_ms: float = 40.0,
    rt60_ms: float = 400.0,
    bargein_after_ms: float = 400.0,
    seed: int = 156,
) -> dict:
    """3-turn double acoustic barge-in flow (or echo-only Turn 1) with a simulated network profile
    that may hand off when the Turn-2 reply starts."""
    if not isinstance(profile, str) or not profile.strip():
        raise ValueError(f"profile must be a non-empty string, got {profile!r}")
    if _has_control_chars(profile):
        raise ValueError(f"profile must not contain control characters, got {profile!r}")
    _validate_nonneg_int("seed", seed)
    _validate_pos_int("wire_sr", wire_sr)
    clip1 = _validate_clip("clip1", clip1)
    clip2 = _validate_clip("clip2", clip2)
    clip3 = _validate_clip("clip3", clip3)
    if start_net not in NET_PROFILES:
        raise ValueError(f"start_net must be one of {sorted(NET_PROFILES)}, got {start_net!r}")
    if handoff_net is not None and handoff_net not in NET_PROFILES:
        raise ValueError(f"handoff_net must be None or one of {sorted(NET_PROFILES)}, got {handoff_net!r}")
    _validate_finite("echo_db", echo_db)
    _validate_finite("echo_delay_ms", echo_delay_ms, min_val=0.0)
    _validate_finite("rt60_ms", rt60_ms, min_val=0.0)
    _validate_finite("bargein_after_ms", bargein_after_ms, min_val=0.0)
    rng = random.Random(seed)
    port = _free_port()
    events: list[dict] = []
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
        pipeline_sample_rate=16000,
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

    if not bargein:
        clip2 = None
        clip3 = None

    phase = 1
    speaker_muted = False
    net = start_net
    handoff_t: float | None = None
    lag_trace: list[tuple[float, str, float | None]] = []
    lag_t2_reply: list[float] = []  # cycle 898: EC lag (ms) sampled while the post-handoff Turn-2 reply plays
    lag_t3_reply: list[float] = []  # cycle 900: EC lag (ms) while the Turn-3 reply plays out (post-hoc from lag_trace)
    t_base_c900: float | None = None
    ec_stats: dict | None = None

    t1_stt_text = None
    t1_first_audio_t = None
    t1_audio_bytes = 0
    t1_bleed_after_ack = 0
    last_t1_audio_t = None

    t2_speech_start_t = None
    bargein1_inter_t = None
    t2_stt_final_t = None
    t2_stt_text = None
    t2_first_audio_t = None
    t2_audio_bytes = 0
    t2_bleed_after_ack = 0

    t3_speech_start_t = None
    bargein2_inter_t = None
    t3_stt_final_t = None
    t3_stt_text = None
    t3_first_audio_t = None
    t3_last_audio_t = None
    t3_audio_bytes = 0
    t3_audio_frames = 0
    t3_tts_end = False

    t3_extra_stt_texts: list[str] = []
    post_t3_echo_stt_texts: list[str] = []
    echo_only_extra_stt: list[str] = []
    c3_done_t = None
    acoustic_inter_count = 0
    post_t3_false_bargeins = 0

    dl_drops = 0
    ul_drops = 0
    # Cycle 839: turn-3 uplink gap instrumentation (simulated-loss run vs real send stall).
    t3_drop_run = 0
    t3_max_drop_run = 0
    t3_last_send_pc = None
    t3_max_send_gap_ms = 0.0
    dl_heap: list = []
    dl_seq = 0
    ul_heap: list = []
    ul_seq = 0

    echo_pending: collections.deque[float] = collections.deque()
    echo_path = StreamingEchoPath(wire_sr, echo_db, echo_delay_ms, rt60_ms)
    noise = AmbientNoise(wire_sr, seed=seed) if ambient else None

    def _net_delay_s() -> float:
        base, jit, _ = NET_PROFILES[net]
        return max(0.0, base + rng.uniform(-jit, jit)) / 1000.0

    def _loss() -> bool:
        return rng.random() * 100.0 < NET_PROFILES[net][2]

    try:
        await asyncio.wait_for(ready.wait(), timeout=10.0)
        async with websockets.connect(f"ws://127.0.0.1:{port}", max_size=None) as ws:
            async def receiver():
                nonlocal phase, speaker_muted, net, handoff_t
                nonlocal t1_stt_text, t1_first_audio_t, t1_audio_bytes, t1_bleed_after_ack, last_t1_audio_t
                nonlocal bargein1_inter_t, t2_stt_final_t, t2_stt_text, t2_first_audio_t
                nonlocal t2_audio_bytes, t2_bleed_after_ack
                nonlocal bargein2_inter_t, t3_stt_final_t, t3_stt_text, t3_first_audio_t
                nonlocal t3_last_audio_t, t3_audio_bytes, t3_audio_frames, t3_tts_end
                nonlocal acoustic_inter_count, post_t3_false_bargeins, dl_drops, dl_seq
                try:
                    async for msg in ws:
                        now = time.perf_counter()
                        if isinstance(msg, (bytes, bytearray, memoryview)):
                            try:
                                raw_bytes = memoryview(msg).cast("B").tobytes()
                            except (BufferError, TypeError, ValueError):
                                continue
                            even_bytes = raw_bytes[: len(raw_bytes) & ~1]
                            if not speaker_muted:
                                if _loss():
                                    dl_drops += 1
                                else:
                                    samples = (
                                        np.frombuffer(even_bytes, dtype=np.int16).astype(np.float32).tolist()
                                        if even_bytes
                                        else []
                                    )
                                    dl_seq += 1
                                    heapq.heappush(dl_heap, (now + _net_delay_s(), dl_seq, samples))
                            if phase == 1:
                                if t1_first_audio_t is None:
                                    t1_first_audio_t = now
                                last_t1_audio_t = now
                                if bargein1_inter_t is not None:
                                    t1_bleed_after_ack += len(raw_bytes)
                                else:
                                    t1_audio_bytes += len(raw_bytes)
                            elif phase == 2:
                                if t2_first_audio_t is None:
                                    t2_first_audio_t = now
                                if bargein2_inter_t is not None:
                                    t2_bleed_after_ack += len(raw_bytes)
                                else:
                                    t2_audio_bytes += len(raw_bytes)
                            else:
                                if t3_first_audio_t is None:
                                    t3_first_audio_t = now
                                t3_last_audio_t = now
                                t3_audio_bytes += len(raw_bytes)
                                t3_audio_frames += 1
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
                                if not bargein or phase >= 3:
                                    post_t3_false_bargeins += 1
                                elif phase == 1 and bargein1_inter_t is None and t2_speech_start_t is not None:
                                    bargein1_inter_t = now
                                    speaker_muted = True
                                    echo_pending.clear()
                                    dl_heap.clear()
                                elif phase == 2 and bargein2_inter_t is None and t3_speech_start_t is not None:
                                    bargein2_inter_t = now
                                    speaker_muted = True
                                    echo_pending.clear()
                                    dl_heap.clear()
                            elif mtype == "stt.final":
                                text = data.get("text")
                                if not bargein:
                                    if t1_stt_text is None:
                                        t1_stt_text = text
                                    else:
                                        echo_only_extra_stt.append(str(text))
                                elif t1_stt_text is None:
                                    t1_stt_text = text
                                elif t2_stt_final_t is None:
                                    if t2_speech_start_t is not None:
                                        t2_stt_final_t = now
                                        t2_stt_text = text
                                        phase = 2
                                        speaker_muted = False
                                        if handoff_net is not None and handoff_t is None:
                                            # mid-call handoff after barge-in #1, before the Turn-2 reply audio
                                            net = handoff_net
                                            handoff_t = now
                                elif t3_stt_final_t is None:
                                    if t3_speech_start_t is not None:
                                        t3_stt_final_t = now
                                        t3_stt_text = text
                                        phase = 3
                                        speaker_muted = False
                                else:
                                    if c3_done_t is not None and (now - c3_done_t) > 1.5:
                                        post_t3_echo_stt_texts.append(str(text))
                                    else:
                                        t3_extra_stt_texts.append(str(text))
                            elif mtype == "tts.end" and phase == 3 and t3_audio_bytes > 0:
                                t3_tts_end = True
                except websockets.ConnectionClosed:
                    pass

            recv_task = asyncio.create_task(receiver())
            try:
                t_base = time.perf_counter()
                t_base_c900 = t_base
                tick = 0
                c1_pos = c2_pos = c3_pos = 0
                c2_active = c3_active = False

                while True:
                    if recv_task.done():
                        break
                    now = time.perf_counter()
                    while dl_heap and dl_heap[0][0] <= now:
                        _, _, samples = heapq.heappop(dl_heap)
                        if not speaker_muted:
                            echo_pending.extend(samples)

                    if (
                        bargein and not c2_active and t1_first_audio_t is not None
                        and (now - t1_first_audio_t) * 1000.0 >= bargein_after_ms
                    ):
                        c2_active = True
                        t2_speech_start_t = now
                    if (
                        bargein and not c3_active and t2_first_audio_t is not None
                        and (now - t2_first_audio_t) * 1000.0 >= bargein_after_ms
                    ):
                        c3_active = True
                        t3_speech_start_t = now

                    user_chunk = np.zeros(chunk_samples, dtype=np.float32)
                    if c1_pos < len(clip1):
                        end = min(c1_pos + chunk_samples, len(clip1))
                        user_chunk[: end - c1_pos] += clip1[c1_pos:end]
                        c1_pos = end
                    if c2_active and c2_pos < len(clip2):
                        end = min(c2_pos + chunk_samples, len(clip2))
                        user_chunk[: end - c2_pos] += clip2[c2_pos:end]
                        c2_pos = end
                    if c3_active and c3_pos < len(clip3):
                        end = min(c3_pos + chunk_samples, len(clip3))
                        user_chunk[: end - c3_pos] += clip3[c3_pos:end]
                        c3_pos = end
                        if c3_pos >= len(clip3) and c3_done_t is None:
                            c3_done_t = now

                    spk_chunk = np.zeros(chunk_samples, dtype=np.float32)
                    if not speaker_muted and echo_pending:
                        for i in range(chunk_samples):
                            if echo_pending:
                                spk_chunk[i] = echo_pending.popleft()
                            else:
                                break
                    echo_chunk = echo_path.process(spk_chunk)
                    mix_f = user_chunk + echo_chunk
                    if noise is not None:
                        mix_f = mix_f + noise.chunk(chunk_samples)
                    mix = np.clip(np.rint(mix_f), -32768, 32767).astype(np.int16).tobytes()

                    _t3_live = c3_active and c3_done_t is None
                    if _loss():
                        ul_drops += 1
                        if _t3_live:
                            t3_drop_run += 1
                            t3_max_drop_run = max(t3_max_drop_run, t3_drop_run)
                    else:
                        t3_drop_run = 0
                        ul_seq += 1
                        heapq.heappush(ul_heap, (now + _net_delay_s(), ul_seq, mix))
                    ws_closed = False
                    while ul_heap and ul_heap[0][0] <= now:
                        _, _, pkt = heapq.heappop(ul_heap)
                        try:
                            await ws.send(pkt)
                        except websockets.ConnectionClosed:
                            ws_closed = True
                            break
                        if c3_active and c3_done_t is None:
                            _pc = time.perf_counter()
                            if t3_last_send_pc is not None:
                                t3_max_send_gap_ms = max(t3_max_send_gap_ms, (_pc - t3_last_send_pc) * 1000.0)
                            t3_last_send_pc = _pc
                    if ws_closed:
                        break

                    if ec_proc is not None and tick % 5 == 0:
                        ll = getattr(ec_proc, "last_lag", None)
                        lag_trace.append((round(now - t_base, 2), net, None if ll is None else round(ll / 16.0, 1)))
                        if ll is not None and phase == 2 and handoff_t is not None and bargein2_inter_t is None:
                            lag_t2_reply.append(round(ll / 16.0, 1))

                    tick += 1
                    target = t_base + tick * (chunk_ms / 1000.0)
                    dt = target - time.perf_counter()
                    if dt > 0:
                        await asyncio.sleep(dt)

                    if not bargein:
                        quiet_margin = 1.0 + rt60_ms / 1000.0 + 2.0 * sum(NET_PROFILES[net][:2]) / 1000.0
                        if (
                            t1_first_audio_t is not None and last_t1_audio_t is not None
                            and not echo_pending and not dl_heap and not ul_heap
                            and (time.perf_counter() - last_t1_audio_t) >= quiet_margin
                        ):
                            break
                        if tick * chunk_ms >= 15000:
                            break
                    else:
                        quiet_margin = 1.0 + rt60_ms / 1000.0 + 2.0 * sum(NET_PROFILES[net][:2]) / 1000.0
                        if (
                            c3_active and c3_pos >= len(clip3)
                            and t3_first_audio_t is not None and t3_last_audio_t is not None
                            and t3_tts_end and not echo_pending and not dl_heap and not ul_heap
                            and (time.perf_counter() - t3_last_audio_t) >= quiet_margin
                        ):
                            break
                        if tick * chunk_ms >= 28000:
                            break

                ec_stats = _ec_stats(ec_proc)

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

    if ec_stats is None:
        ec_stats = _ec_stats(ec_proc)
    final_net = net
    # cycle 900: tts.end arrives right after first audio (server outpaces real time), so c899's live window was
    # 0-1 samples. Window = Turn-3 first audio .. + playout duration (PCM16 at wire_sr) - 200 ms tail.
    if t_base_c900 is not None and t3_first_audio_t is not None and t3_audio_bytes > 0:
        _w0 = t3_first_audio_t - t_base_c900
        _w1 = _w0 + t3_audio_bytes / 2.0 / wire_sr - 0.2
        lag_t3_reply = [lv for tt, _n, lv in lag_trace if lv is not None and _w0 <= tt <= _w1]
    lag_by_net: dict[str, list[float]] = collections.defaultdict(list)
    for _, nname, lv in lag_trace:
        if lv is not None:
            lag_by_net[nname].append(lv)

    base = {
        "profile": profile,
        "wire_sr": wire_sr,
        "rt60_ms": rt60_ms,
        "echo_db": echo_db,
        "echo_delay_ms": echo_delay_ms,
        "start_net": start_net,
        "handoff_net": handoff_net,
        "final_net": final_net,
        "seed": seed,
        "dl_drops": dl_drops,
        "ul_drops": ul_drops,
        "t3_ul_max_drop_run_chunks": t3_max_drop_run,
        "t3_ul_max_drop_run_ms": round(t3_max_drop_run * chunk_samples * 1000.0 / wire_sr, 1),
        "t3_ul_max_send_gap_ms": round(t3_max_send_gap_ms, 1),
        "ambient": ambient,
        "ambient_bursts": len(noise.bursts) if noise is not None else 0,
        "turn1_stt_text": t1_stt_text,
        "turn1_audio_bytes": t1_audio_bytes,
        "acoustic_interrupted_count": acoustic_inter_count,
        "lag_trace_by_net_ms": {k: {"n": len(v), "median": round(float(np.median(v)), 1),
                                    "min": min(v), "max": max(v)} for k, v in lag_by_net.items()},
        "echo_cancel_stats": ec_stats,
    }

    if not bargein:
        ok = (
            t1_audio_bytes > 0
            and acoustic_inter_count == 0
            and len(echo_only_extra_stt) == 0
        )
        base.update({
            "name": f"{profile}__echo_only",
            "ok": ok,
            "echo_only_extra_stt_texts": echo_only_extra_stt,
        })
        return base

    c2_lead = _leading_silence_ms(clip2, wire_sr, chunk_samples)
    c3_lead = _leading_silence_ms(clip3, wire_sr, chunk_samples)
    b1_ms = round(max(0.0, (bargein1_inter_t - t2_speech_start_t) * 1000.0), 2) if (bargein1_inter_t is not None and t2_speech_start_t is not None) else None
    b1_onset = round(b1_ms - c2_lead, 2) if b1_ms is not None else None
    b2_ms = round(max(0.0, (bargein2_inter_t - t3_speech_start_t) * 1000.0), 2) if (bargein2_inter_t is not None and t3_speech_start_t is not None) else None
    b2_onset = round(b2_ms - c3_lead, 2) if b2_ms is not None else None
    c2_voiced = _voiced_onset_ms(clip2, wire_sr, chunk_samples)
    c3_voiced = _voiced_onset_ms(clip3, wire_sr, chunk_samples)
    b1_voiced = round(b1_ms - c2_voiced, 2) if b1_ms is not None else None  # cycle 896: diagnostic only, not a pass criterion
    b2_voiced = round(b2_ms - c3_voiced, 2) if b2_ms is not None else None
    t2_v2v = round(max(0.0, (t2_first_audio_t - t2_stt_final_t) * 1000.0), 2) if (t2_first_audio_t is not None and t2_stt_final_t is not None) else None
    t3_v2v = round(max(0.0, (t3_first_audio_t - t3_stt_final_t) * 1000.0), 2) if (t3_first_audio_t is not None and t3_stt_final_t is not None) else None

    lag_ok = True
    if handoff_net is not None:
        last_lag = ec_stats["last_lag_ms"] if ec_stats else None
        if handoff_net == "3g":
            lag_ok = last_lag is not None and last_lag >= 120.0
        else:
            lag_ok = last_lag is not None and last_lag <= 110.0
        lag_ok = lag_ok and handoff_t is not None
    # cycle 898 (diagnostic, not a pass criterion yet): same thresholds on the median lag held during the
    # post-handoff Turn-2 reply, so an end-of-playout weak-corr jump read at teardown does not decide it.
    lag_reply_med = float(np.median(lag_t2_reply)) if lag_t2_reply else None
    lag_reply_ok = None
    # cycle 899: the c898 Turn-2 window was EC convergence; the Turn-3 reply is converged and is the reply a stale
    # lag would actually affect (diagnostic, not a pass criterion yet).
    lag_t3_med = float(np.median(lag_t3_reply)) if lag_t3_reply else None
    lag_t3_ok = None
    if handoff_net is not None:
        lag_t3_ok = (lag_t3_med is not None and handoff_t is not None
                     and (lag_t3_med >= 120.0 if handoff_net == "3g" else lag_t3_med <= 110.0))
    if handoff_net is not None:
        lag_reply_ok = (lag_reply_med is not None and handoff_t is not None
                        and (lag_reply_med >= 120.0 if handoff_net == "3g" else lag_reply_med <= 110.0))

    if handoff_net is None:
        # ambient single barge-in: Turn 2 reply plays out; count interruptions beyond the one barge-in
        ok = (
            t1_audio_bytes > 0
            and acoustic_inter_count >= 1
            and b1_onset is not None and 50.0 <= b1_onset < 800.0
            and t1_bleed_after_ack == 0
            and bool(t2_stt_text)
            and t2_audio_bytes > 0
            and t2_v2v is not None and 0.0 <= t2_v2v < 1000.0
        )
    else:
        ok = (
            t1_audio_bytes > 0
            and b1_onset is not None and 50.0 <= b1_onset < 800.0
            and t1_bleed_after_ack == 0
            and bool(t2_stt_text)
            and (start_net != "wifi" or "lagos" in (t2_stt_text or "").lower())
            and t2_audio_bytes > 0
            and t2_v2v is not None and 0.0 <= t2_v2v < 1000.0
            and b2_onset is not None and 50.0 <= b2_onset < 800.0
            and t2_bleed_after_ack == 0
            and bool(t3_stt_text)
            and t3_audio_bytes > 0
            and t3_v2v is not None and 0.0 <= t3_v2v < 1000.0
            and post_t3_false_bargeins == 0
            and acoustic_inter_count == 2
            and len(post_t3_echo_stt_texts) == 0
            # cycle 901: pass criterion is now the Turn-3 reply lag (c900: agrees with the teardown check on all
            # 47/47 runs that had a Turn-3 reply, and cannot be flipped by an end-of-playout weak-corr jump).
            # The teardown check stays reported as lag_tracks_handoff.
            and lag_t3_ok is True
        )
    base.update({
        "name": f"{profile}__acoustic_bargein" if handoff_net is None else f"{profile}__back_to_back_3turn",
        "ok": ok,
        "turn1_bleed_after_ack_bytes": t1_bleed_after_ack,
        "bargein1_from_speech_onset_ms": b1_onset,
        "turn2_stt_text": t2_stt_text,
        "turn2_audio_bytes": t2_audio_bytes,
        "turn2_v2v_ms": t2_v2v,
        "turn2_bleed_after_ack_bytes": t2_bleed_after_ack,
        "bargein2_from_speech_onset_ms": b2_onset,
        "bargein1_from_voiced_onset_ms": b1_voiced,
        "bargein2_from_voiced_onset_ms": b2_voiced,
        "voiced_onset_rms": VOICED_ONSET_RMS,
        "turn3_stt_text": t3_stt_text,
        "turn3_audio_bytes": t3_audio_bytes,
        "turn3_v2v_ms": t3_v2v,
        "post_turn3_false_bargeins": post_t3_false_bargeins,
        "turn3_extra_stt_texts": t3_extra_stt_texts,
        "post_turn3_echo_stt_texts": post_t3_echo_stt_texts,
        "lag_tracks_handoff": lag_ok if handoff_net is not None else None,
        "lag_t2_reply_median_ms": None if lag_reply_med is None else round(lag_reply_med, 1),
        "lag_t2_reply_n": len(lag_t2_reply),
        "lag_tracks_handoff_reply": lag_reply_ok,
        "lag_t3_reply_median_ms": None if lag_t3_med is None else round(lag_t3_med, 1),
        "lag_t3_reply_n": len(lag_t3_reply),
        "lag_tracks_handoff_t3": lag_t3_ok,
        "lag_pass_criterion": "t3_reply" if handoff_net is not None else None,
    })
    return base


async def main() -> int:
    os.environ["VS_VAD"] = "silero"
    os.environ["VS_WHISPER_STT"] = "faster"
    # Opt-in STT model override (cycle 808, as cycle 802); default stays tiny.en.
    os.environ["VS_WHISPER_MODEL"] = os.environ.get("VS_PROBE_WHISPER_MODEL", "").strip() or "tiny.en"
    os.environ["VS_WHISPER_LLM"] = "llama"
    os.environ["VS_WHISPER_TTS"] = "piper"
    for k in list(os.environ):
        if k.startswith("VS_ECHO_") or k in ("VS_WHISPER_MAX_NO_SPEECH", "VS_WHISPER_MIN_LOGPROB", "VS_WHISPER_LOGPROB_MIN_NO_SPEECH", "VS_WHISPER_MIN_RMS", "VS_WHISPER_TRIM_LEAD"):
            os.environ.pop(k, None)

    clip1_path = ROOT / "fixtures/audio/probe_clip_24k.pcm"
    clip2_path = ROOT / "fixtures/audio/synth_pause_clip_24k.pcm"
    if not clip1_path.is_file() or not clip2_path.is_file():
        print(f"Missing fixtures: {clip1_path} / {clip2_path}", file=sys.stderr)
        return 2

    t0 = time.perf_counter()
    preload = wl.preload_models(parallel=True, warmup=True)
    preload_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    c1_16k = _load_clip_f32(clip1_path, 16000, max_secs=3.2, pad_silence_s=1.0)
    c2_16k = _load_clip_f32(clip2_path, 16000, max_secs=2.4, pad_silence_s=1.0)
    c1_8k = _load_clip_f32(clip1_path, 8000, max_secs=3.2, pad_silence_s=1.0)
    c2_8k = _load_clip_f32(clip2_path, 8000, max_secs=2.4, pad_silence_s=1.0)

    def _norm(res):
        return dict(res) if isinstance(res, Mapping) else res

    # Cycle 836: VS_PROBE_CASES (comma list of case names) runs a subset; VS_PROBE_SEED_OFFSET shifts every seed.
    _seed_off = int(os.environ.get("VS_PROBE_SEED_OFFSET", "0") or 0)
    _case_specs = [
        ("handoff_wifi_to_3g_8k", 8000, c1_8k, c2_8k, dict(start_net="wifi", handoff_net="3g", seed=156)),
        ("handoff_3g_to_wifi_8k", 8000, c1_8k, c2_8k, dict(start_net="3g", handoff_net="wifi", seed=157)),
        ("ambient_bursts_reverb_16k", 16000, c1_16k, c2_16k, dict(ambient=True, bargein=False, seed=158)),
        ("ambient_bursts_reverb_16k", 16000, c1_16k, c2_16k, dict(ambient=True, bargein=True, seed=158)),
    ]
    _only = {c.strip() for c in os.environ.get("VS_PROBE_CASES", "").split(",") if c.strip()}
    results = []
    for _name, _sr, _ca, _cb, _kw in _case_specs:
        if _only and _name not in _only:
            continue
        _kw = dict(_kw, seed=_kw["seed"] + _seed_off)
        results.append(_norm(await run_multiturn_net_case(_name, _sr, _ca, _cb, _ca, **_kw)))
        print(json.dumps(results[-1]), flush=True)

    all_ok = bool(results) and all(isinstance(r, Mapping) and r.get("ok") is True for r in results)
    report = {
        "probe": "pipecat_ws_handoff_ambient_acoustic_bargein",
        "resampler_backend": RESAMPLER_BACKEND,
        "preload_ms": preload_ms,
        "all_ok": all_ok,
        "passed": sum(1 for r in results if isinstance(r, Mapping) and r.get("ok") is True),
        "total": len(results),
        "cases": results,
        "scope_note": (
            "Loopback 127.0.0.1 WebSocket with real local CPU models (faster-whisper tiny.en, llama.cpp "
            "Qwen2.5-0.5B, Piper en_US-lessac-low, Silero VAD), simulated synthetic RIR echo coupling, "
            "deterministically simulated Wi-Fi/3G delay/jitter/packet-drop handoff and synthetic ambient "
            "noise; not a real room, speaker, microphone, or radio link."
        ),
    }
    out_path = Path(os.environ.get("VS_PROBE_OUT", str(ROOT / "probe-results" / "pipecat_ws_handoff_ambient_acoustic_bargein_cycle156.json")))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(f"WROTE {out_path}")
    print(f"ALL_OK={all_ok} ({report['passed']}/{report['total']}) preload_ms={preload_ms}")
    for r in results:
        if not isinstance(r, Mapping):
            continue
        if "bargein1_from_speech_onset_ms" in r:
            print(
                f"  {r.get('name')}: ok={r.get('ok')} b1={r.get('bargein1_from_speech_onset_ms')}ms "
                f"t2_v2v={r.get('turn2_v2v_ms')}ms t2_stt={r.get('turn2_stt_text')!r} "
                f"b2={r.get('bargein2_from_speech_onset_ms')}ms t3_v2v={r.get('turn3_v2v_ms')}ms t3_stt={r.get('turn3_stt_text')!r} "
                f"bleed={r.get('turn1_bleed_after_ack_bytes')}/{r.get('turn2_bleed_after_ack_bytes')}B "
                f"post_t3_false={r.get('post_turn3_false_bargeins')} inter={r.get('acoustic_interrupted_count')} "
                f"drops=dl:{r.get('dl_drops')}/ul:{r.get('ul_drops')} lag_by_net={r.get('lag_trace_by_net_ms')} ec={r.get('echo_cancel_stats')}"
            )
        else:
            print(
                f"  {r.get('name')}: ok={r.get('ok')} inter={r.get('acoustic_interrupted_count')} "
                f"extra_stt={r.get('echo_only_extra_stt_texts')} ambient_bursts={r.get('ambient_bursts')} ec={r.get('echo_cancel_stats')}"
            )
    return 0 if all_ok else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
