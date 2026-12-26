"""Silero VAD false-start probe: feeds SYNTHETIC non-user audio (seeded white/pink noise at fixed RMS,
and the bot's own Piper voice attenuated to model leftover speaker echo) through pipecat's
SileroVADAnalyzer in 20 ms buffers and counts QUIET->SPEAKING onsets per start_secs. Every onset on
these inputs would be a false barge-in. A real speech clip (JFK) is the positive control.
Usage: python vad_false_start_probe.py > probe-results/vad_false_start.json"""
from __future__ import annotations

import asyncio
import json
import math
import os
import sys
from pathlib import Path
from typing import Iterable, Sequence

import numpy as np
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.audio.vad.vad_analyzer import VADParams, VADState

SR = 16000
ROOT = Path(__file__).resolve().parents[3]
DEFAULT_BOT_CLIP = ROOT / "fixtures" / "audio" / "synth_pause_clip_24k.pcm"
DEFAULT_USER_CLIP = ROOT / "fixtures" / "audio" / "probe_clip_24k.pcm"
DEFAULT_START_SECS = (0.2, 0.1, 0.05)


def _validate_finite(val: object, name: str, *, min_val: float | None = None, positive: bool = False) -> float:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise ValueError(f"{name} must be a finite number, got {val!r}")
    try:
        f = float(val)
    except OverflowError as e:
        raise ValueError(f"{name} overflows float64: {val!r}") from e
    if not math.isfinite(f):
        raise ValueError(f"{name} must be finite, got {val!r}")
    if positive and f <= 0.0:
        raise ValueError(f"{name} must be positive, got {val!r}")
    if min_val is not None and f < min_val:
        raise ValueError(f"{name} must be >= {min_val}, got {val!r}")
    return f


def _has_control_chars(s: str) -> bool:
    return any(ord(c) < 0x20 or ord(c) == 0x7F for c in s)


def _validate_path(raw: object, name: str = "path") -> Path:
    if not isinstance(raw, (str, os.PathLike)):
        raise ValueError(f"{name} must be a path or str, got {type(raw).__name__}")
    raw_s = os.fspath(raw)
    if not isinstance(raw_s, str) or not raw_s.strip() or _has_control_chars(raw_s):
        raise ValueError(f"{name} must be a non-empty str path without ASCII control characters")
    return Path(raw_s)


def _validate_1d_audio(x: object, name: str = "x") -> np.ndarray:
    raw = np.asarray(x)
    if raw.dtype == np.bool_:
        raise ValueError(f"{name} must be numeric audio, not bool")
    try:
        arr = raw.astype(np.float64, copy=False)
    except (TypeError, ValueError, OverflowError) as e:
        raise ValueError(f"{name} must be a numeric 1D array") from e
    if arr.ndim != 1 or arr.size == 0 or not np.all(np.isfinite(arr)):
        raise ValueError(f"{name} must be a non-empty 1D array of finite samples")
    return arr


def load24(path: str | Path) -> np.ndarray:
    p = _validate_path(path, "path")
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
    return np.interp(np.arange(0, len(x), 1.5), np.arange(len(x)), x)


def scale(x: np.ndarray, rms: float) -> np.ndarray:
    arr = _validate_1d_audio(x, "x")
    target_rms = _validate_finite(rms, "rms", min_val=0.0)
    peak = float(np.max(np.abs(arr)))
    if peak <= 1e-12 or target_rms == 0.0:
        return np.zeros(arr.size, dtype=np.int16)
    normed = arr / peak
    unit_rms = float(np.sqrt((normed ** 2).mean()))
    if unit_rms <= 1e-12:
        return np.zeros(arr.size, dtype=np.int16)
    return np.clip(np.rint(normed * (target_rms / unit_rms)), -32768, 32767).astype(np.int16)


def pink(n: int, rng: np.random.Generator) -> np.ndarray:
    if isinstance(n, bool) or not isinstance(n, int) or n <= 0 or n > sys.maxsize:
        raise ValueError(f"n must be a positive int <= {sys.maxsize}, got {n!r}")
    if not callable(getattr(rng, "standard_normal", None)):
        raise ValueError("rng must provide a callable standard_normal method")
    w = np.fft.rfft(rng.standard_normal(n))
    f = np.arange(len(w), dtype=np.float64)
    f[0] = 1.0
    return np.fft.irfft(w / np.sqrt(f), n)


async def onsets(pcm: np.ndarray, start_secs: float) -> list[int]:
    s_val = _validate_finite(start_secs, "start_secs", positive=True)
    raw = np.asarray(pcm)
    if raw.dtype == np.bool_:
        raise ValueError("pcm must be numeric audio, not bool")
    if raw.dtype == np.int16:
        if raw.ndim != 1 or raw.size == 0:
            raise ValueError("pcm must be a non-empty 1D array of finite samples")
        pcm16 = raw
    else:
        arr = _validate_1d_audio(raw, "pcm")
        pcm16 = np.clip(np.rint(arr), -32768, 32767).astype(np.int16)
    vad = SileroVADAnalyzer(sample_rate=SR, params=VADParams(start_secs=s_val, stop_secs=0.2))
    vad.set_sample_rate(SR)
    b, f, prev, on = pcm16.tobytes(), 640, VADState.QUIET, []
    for i in range(0, len(b) - f + 1, f):
        st = await vad.analyze_audio(b[i:i + f])
        if st == VADState.SPEAKING and prev != VADState.SPEAKING and prev != VADState.STOPPING:
            on.append(round((i + f) / 32.0))
        prev = st
    return on


async def run_probe(
    bot_clip: str | Path = DEFAULT_BOT_CLIP,
    user_clip: str | Path = DEFAULT_USER_CLIP,
    start_secs_list: Sequence[float] | Iterable[float] = DEFAULT_START_SECS,
) -> dict:
    if isinstance(start_secs_list, (str, bytes, bytearray, memoryview)):
        raise ValueError("start_secs_list must be a sequence of positive finite numbers, not str/bytes")
    try:
        start_iter = iter(start_secs_list)
    except TypeError as e:
        raise ValueError(f"start_secs_list must be an iterable of positive finite numbers, got {start_secs_list!r}") from e
    validated_starts = tuple(
        (s, _validate_finite(s, "start_secs", positive=True)) for s in start_iter
    )
    if not validated_starts:
        raise ValueError("start_secs_list must not be empty")
    rng = np.random.default_rng(1234)
    n = SR * 10
    bot = load24(bot_clip)
    bot_rms = float(np.sqrt((bot ** 2).mean()))
    cases: dict[str, np.ndarray] = {}
    for r in (100, 300, 1000, 3000):
        cases[f"white_noise_rms{r}_10s"] = scale(rng.standard_normal(n), r)
        cases[f"pink_noise_rms{r}_10s"] = scale(pink(n, rng), r)
    for db in (-30, -20, -12, -6):
        g = 10.0 ** (db / 20.0)
        cases[f"bot_piper_echo_{db}dB"] = np.clip(np.rint(bot * g), -32768, 32767).astype(np.int16)
        cases[f"bot_piper_echo_{db}dB_plus_pink300"] = np.clip(
            np.rint(bot * g + scale(pink(len(bot), rng), 300).astype(np.float64)), -32768, 32767
        ).astype(np.int16)
    control = np.concatenate([load24(user_clip), np.zeros(SR, dtype=np.float64)])
    cases["CONTROL_jfk_real_speech"] = np.clip(np.rint(control), -32768, 32767).astype(np.int16)
    out = {
        "label": "MEASURED LOCAL Silero VAD decisions (pipecat SileroVADAnalyzer, stop_secs 0.2, 20 ms buffers) on SYNTHETIC inputs: seeded noise and attenuated Piper bot voice as a model of leftover echo. Not a real room or real echo-canceller output.",
        "bot_voice_rms_0dB": round(bot_rms, 1),
        "onsets_ms_by_case": {},
    }
    for name, pcm in cases.items():
        out["onsets_ms_by_case"][name] = {
            str(raw_s): await onsets(pcm, val_s) for raw_s, val_s in validated_starts
        }
    return out


async def main() -> int:
    out = await run_probe()
    print(json.dumps(out, indent=1, allow_nan=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
