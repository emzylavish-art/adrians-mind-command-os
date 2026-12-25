#!/usr/bin/env python3
"""Build fixtures/audio/synth_pause_clip_24k.pcm: SYNTHETIC speech (Piper en_US-lessac-low), two
phrases with a 600 ms silent gap, 300 ms lead and tail silence, PCM16 mono 24 kHz.
Run with server/pipecat/.venv/bin/python."""
from __future__ import annotations

import math
import os
import sys
from pathlib import Path
from typing import Any

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUT = ROOT / "fixtures" / "audio" / "synth_pause_clip_24k.pcm"
DEFAULT_TARGET_SR = 24000
MAX_SAMPLE_RATE = 192_000
MAX_SILENCE_MS = 60_000.0
MAX_PCM_BYTES = 28_800_000  # 10 min of 24 kHz PCM16 mono

A, B = "What is the weather like in Lagos", "and should I bring an umbrella today?"


def _validate_pos_int(name: str, value: Any, *, max_val: int | None = None) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ValueError(f"{name} must be a positive int, got {value!r}")
    if max_val is not None and value > max_val:
        raise ValueError(f"{name} out of range ({value} > {max_val})")
    return value


def _validate_nonneg_finite(name: str, value: Any, *, max_val: float | None = None) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite number >= 0, got {value!r}")
    try:
        out = float(value)
    except OverflowError as exc:
        raise ValueError(f"{name} out of float range: {value!r}") from exc
    if not math.isfinite(out) or out < 0.0:
        raise ValueError(f"{name} must be a finite number >= 0, got {value!r}")
    if max_val is not None and out > max_val:
        raise ValueError(f"{name} out of range ({out} > {max_val})")
    return out


def silence(ms: float, target_sr: int = DEFAULT_TARGET_SR) -> np.ndarray:
    ms_f = _validate_nonneg_finite("ms", ms, max_val=MAX_SILENCE_MS)
    sr = _validate_pos_int("target_sr", target_sr, max_val=MAX_SAMPLE_RATE)
    n_f = sr * (ms_f / 1000.0)
    if not math.isfinite(n_f):
        raise ValueError(f"silence duration overflowed sample count: ms={ms!r}, target_sr={target_sr!r}")
    return np.zeros(int(round(n_f)), dtype=np.float32)


def speak(v: Any, text: str, target_sr: int = DEFAULT_TARGET_SR) -> np.ndarray:
    synthesize = getattr(v, "synthesize", None)
    if not callable(synthesize):
        raise ValueError("voice must expose a callable synthesize(text) method")
    if not isinstance(text, str) or not text.strip():
        raise ValueError(f"text must be a non-empty string, got {text!r}")
    sr_out = _validate_pos_int("target_sr", target_sr, max_val=MAX_SAMPLE_RATE)

    chunks = list(synthesize(text))
    if not chunks:
        raise ValueError(f"voice.synthesize returned no audio chunks for text={text!r}")

    rate = getattr(chunks[0], "sample_rate", None)
    rate_i = _validate_pos_int("sample_rate", rate, max_val=MAX_SAMPLE_RATE)
    raw_parts: list[bytes] = []
    total_bytes = 0
    for idx, c in enumerate(chunks):
        c_rate = getattr(c, "sample_rate", rate_i)
        if _validate_pos_int(f"chunk[{idx}].sample_rate", c_rate, max_val=MAX_SAMPLE_RATE) != rate_i:
            raise ValueError(f"inconsistent chunk sample_rate at index {idx}: {c_rate!r} != {rate_i!r}")
        raw = getattr(c, "audio_int16_bytes", None)
        if not isinstance(raw, (bytes, bytearray, memoryview)):
            raise ValueError(f"chunk[{idx}].audio_int16_bytes must be bytes-like")
        b = bytes(raw)
        if len(b) % 2:
            b = b[:-1]
        if b:
            total_bytes += len(b)
            if total_bytes > MAX_PCM_BYTES:
                raise ValueError(f"synthesized PCM exceeds maximum {MAX_PCM_BYTES} bytes")
            raw_parts.append(b)
    pcm = b"".join(raw_parts)
    if len(pcm) < 2:
        raise ValueError(f"voice.synthesize returned empty PCM for text={text!r}")

    x = np.frombuffer(pcm, dtype=np.int16).astype(np.float32)
    if rate_i == sr_out:
        return x
    n_f = len(x) * float(sr_out) / float(rate_i)
    if not math.isfinite(n_f):
        raise ValueError(f"resampled length overflowed: len={len(x)}, rate={rate_i}, target_sr={sr_out}")
    n = max(1, int(round(n_f)))
    if len(x) == 1:
        return np.full(n, float(x[0]), dtype=np.float32)
    return np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x).astype(np.float32)


def build_synth_pause_clip(
    out_path: str | os.PathLike[str] = DEFAULT_OUT,
    *,
    voice: Any = None,
    target_sr: int = DEFAULT_TARGET_SR,
    lead_ms: float = 300.0,
    gap_ms: float = 600.0,
    tail_ms: float = 300.0,
    phrase_a: str = A,
    phrase_b: str = B,
) -> tuple[Path, float]:
    if not isinstance(out_path, (str, os.PathLike)):
        raise ValueError(f"out_path must be a path or str, got {type(out_path).__name__}")
    raw_out = os.fspath(out_path)
    if not isinstance(raw_out, str) or not raw_out.strip():
        raise ValueError("out_path must be a non-empty path")
    out = Path(raw_out)
    sr = _validate_pos_int("target_sr", target_sr, max_val=MAX_SAMPLE_RATE)
    if voice is None:
        wl_dir = str(ROOT / "server" / "whisper_loop")
        if wl_dir not in sys.path:
            sys.path.insert(0, wl_dir)
        from piper_tts import load_voice

        voice = load_voice()

    y = np.concatenate(
        [
            silence(lead_ms, sr),
            speak(voice, phrase_a, sr),
            silence(gap_ms, sr),
            speak(voice, phrase_b, sr),
            silence(tail_ms, sr),
        ]
    )
    out.parent.mkdir(parents=True, exist_ok=True)
    pcm = np.clip(y, -32768, 32767).astype(np.int16).tobytes()
    with out.open("wb") as fh:
        fh.write(pcm)
    return out, round(len(y) / float(sr), 2)


def main() -> int:
    out, secs = build_synth_pause_clip()
    print(out, secs, "s")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
