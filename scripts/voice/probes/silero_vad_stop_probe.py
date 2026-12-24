"""Real Silero VAD stop-delay probe: feeds a recorded 24 kHz clip (resampled to 16 kHz) plus
trailing silence through pipecat's SileroVADAnalyzer in 20 ms buffers and reports, for each
stop_secs, when SPEAKING->QUIET fires relative to the last frame >= 400 RMS (the threshold the
whisper_loop pause tracker uses). Also lists mid-utterance STOPPING spans that did not end the
turn. Usage: python silero_vad_stop_probe.py [clip.pcm] [trail_ms]"""
from __future__ import annotations

import asyncio
import json
import math
import sys
from pathlib import Path
from typing import Sequence

import numpy as np
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.audio.vad.vad_analyzer import VADParams, VADState

ROOT = Path(__file__).resolve().parents[3]
DEFAULT_CLIP = ROOT / "fixtures" / "audio" / "probe_clip_24k.pcm"
DEFAULT_STOP_SECS = (0.2, 0.3, 0.5, 0.8)


def _load_pcm24_to_16k(path: str | Path) -> np.ndarray:
    p = Path(path)
    if not p.is_file():
        alt = ROOT / p
        if alt.is_file():
            p = alt
        else:
            raise FileNotFoundError(f"PCM clip not found: {path}")
    raw = p.read_bytes()
    if not raw:
        raise ValueError(f"PCM clip is empty: {p}")
    if len(raw) % 2 != 0:
        raise ValueError(f"PCM clip has odd byte length ({len(raw)}): {p}")
    x = np.frombuffer(raw, dtype=np.int16).astype(np.float32)
    y = np.interp(np.arange(0, len(x), 1.5), np.arange(len(x)), x)
    return np.clip(np.rint(y), -32768, 32767).astype(np.int16)


async def run(pcm16k: bytes, stop_secs: float) -> tuple[list[float], list[float]]:
    if not isinstance(pcm16k, (bytes, bytearray, memoryview)):
        raise TypeError("pcm16k must be bytes-like")
    if len(pcm16k) % 2 != 0:
        raise ValueError(f"pcm16k must have even byte length, got {len(pcm16k)}")
    if isinstance(stop_secs, bool) or not isinstance(stop_secs, (int, float)) or not math.isfinite(stop_secs) or stop_secs <= 0:
        raise ValueError(f"stop_secs must be a positive finite number, got {stop_secs!r}")
    vad = SileroVADAnalyzer(sample_rate=16000, params=VADParams(stop_secs=float(stop_secs)))
    vad.set_sample_rate(16000)
    f = 320 * 2
    prev, stops, quiet_at = None, [], []
    buf = bytes(pcm16k)
    for i in range(0, len(buf) - f + 1, f):
        st = await vad.analyze_audio(buf[i:i + f])
        t = (i + f) / 32.0  # ms at end of this buffer
        if st != prev:
            if st == VADState.STOPPING:
                stops.append(t)
            if st == VADState.QUIET and prev in (VADState.STOPPING, VADState.SPEAKING):
                quiet_at.append(t)
            prev = st
    return stops, quiet_at


async def run_probe(
    path: str | Path = DEFAULT_CLIP,
    trail_ms: float = 1500.0,
    stop_secs_list: Sequence[float] = DEFAULT_STOP_SECS,
) -> dict:
    if isinstance(trail_ms, bool) or not isinstance(trail_ms, (int, float)) or not math.isfinite(trail_ms) or trail_ms < 0:
        raise ValueError(f"trail_ms must be a non-negative finite number, got {trail_ms!r}")
    if not stop_secs_list:
        raise ValueError("stop_secs_list must not be empty")
    y = _load_pcm24_to_16k(path)
    y = np.concatenate([y, np.zeros(int(round(16 * trail_ms)), dtype=np.int16)])
    fr = [float(np.sqrt((y[i:i + 320].astype(np.float32) ** 2).mean())) for i in range(0, len(y) - 319, 320)]
    loud_indices = [i for i, v in enumerate(fr) if v >= 400.0]
    last_loud = (max(loud_indices) + 1) * 20.0 if loud_indices else None
    out = {
        "label": "MEASURED LOCAL (real Silero VAD via pipecat SileroVADAnalyzer, recorded clip, 20 ms buffers)",
        "clip": str(path),
        "trail_ms": float(trail_ms),
        "last_frame_over_400rms_ms": last_loud,
        "by_stop_secs": {},
    }
    pcm_bytes = y.tobytes()
    for s in stop_secs_list:
        stops, quiet = await run(pcm_bytes, float(s))
        final = quiet[-1] if quiet else None
        out["by_stop_secs"][str(s)] = {
            "stopping_at_ms": stops,
            "quiet_at_ms": quiet,
            "turn_end_after_last_loud_ms": round(final - last_loud, 1) if (final is not None and last_loud is not None) else None,
        }
    return out


async def main(path: str | Path = DEFAULT_CLIP, trail_ms: float = 1500.0) -> int:
    out = await run_probe(path, trail_ms)
    print(json.dumps(out, indent=1, allow_nan=False))
    return 0


if __name__ == "__main__":
    a = sys.argv[1:]
    clip_arg = a[0] if a else DEFAULT_CLIP
    trail_arg = float(a[1]) if len(a) > 1 else 1500.0
    raise SystemExit(asyncio.run(main(clip_arg, trail_arg)))
