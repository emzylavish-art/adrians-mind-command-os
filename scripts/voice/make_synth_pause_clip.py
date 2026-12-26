#!/usr/bin/env python3
"""Build fixtures/audio/synth_pause_clip_24k.pcm: SYNTHETIC speech (Piper en_US-lessac-low), two
phrases with a 600 ms silent gap, 300 ms lead and tail silence, PCM16 mono 24 kHz.
Run with server/pipecat/.venv/bin/python."""
from __future__ import annotations

import math
import os
import re
import sys
import tempfile
from pathlib import Path
from typing import Any, Sequence

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUT = ROOT / "fixtures" / "audio" / "synth_pause_clip_24k.pcm"
DEFAULT_TARGET_SR = 24000
MAX_SAMPLE_RATE = 192_000
MAX_SILENCE_MS = 60_000.0
MAX_PCM_BYTES = 28_800_000  # 10 min of 24 kHz PCM16 mono
MAX_PATH_CHARS = 4096
MAX_TEXT_CHARS = 4096
MAX_CHUNKS = 10_000

_CTRL_RE = re.compile(r"[\x00-\x1f\x7f]")
_TEXT_CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")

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


def _validate_out_path(out_path: str | os.PathLike[str]) -> Path:
    if not isinstance(out_path, (str, os.PathLike)):
        raise ValueError(f"out_path must be a path or str, got {type(out_path).__name__}")
    raw_out = os.fspath(out_path)
    if not isinstance(raw_out, str) or not raw_out.strip():
        raise ValueError("out_path must be a non-empty path")
    if len(raw_out) > MAX_PATH_CHARS:
        raise ValueError(f"out_path exceeds maximum length ({len(raw_out)} > {MAX_PATH_CHARS})")
    if _CTRL_RE.search(raw_out):
        raise ValueError("out_path must not contain NUL or ASCII control characters")
    out = Path(raw_out)
    if out.exists() and not out.is_file():
        raise ValueError(f"out_path exists and is not a regular file: {out}")
    if out.parent.exists() and not out.parent.is_dir():
        raise ValueError(f"out_path parent exists and is not a directory: {out.parent}")
    return out


def _validate_text(text: Any) -> str:
    if not isinstance(text, str) or not text.strip():
        raise ValueError(f"text must be a non-empty string, got {text!r}")
    if len(text) > MAX_TEXT_CHARS:
        raise ValueError(f"text length {len(text)} exceeds maximum {MAX_TEXT_CHARS}")
    if _TEXT_CTRL_RE.search(text):
        raise ValueError("text must not contain NUL or ASCII control characters")
    return text


def silence(ms: float, target_sr: int = DEFAULT_TARGET_SR) -> np.ndarray:
    ms_f = _validate_nonneg_finite("ms", ms, max_val=MAX_SILENCE_MS)
    sr = _validate_pos_int("target_sr", target_sr, max_val=MAX_SAMPLE_RATE)
    n_f = sr * (ms_f / 1000.0)
    if not math.isfinite(n_f):
        raise ValueError(f"silence duration overflowed sample count: ms={ms!r}, target_sr={target_sr!r}")
    n = int(round(n_f))
    if n * 2 > MAX_PCM_BYTES:
        raise ValueError(f"silence PCM exceeds maximum {MAX_PCM_BYTES} bytes")
    return np.zeros(n, dtype=np.float32)


def speak(v: Any, text: str, target_sr: int = DEFAULT_TARGET_SR) -> np.ndarray:
    synthesize = getattr(v, "synthesize", None)
    if not callable(synthesize):
        raise ValueError("voice must expose a callable synthesize(text) method")
    clean_text = _validate_text(text)
    sr_out = _validate_pos_int("target_sr", target_sr, max_val=MAX_SAMPLE_RATE)

    chunk_iter = synthesize(clean_text)
    if chunk_iter is None:
        raise ValueError(f"voice.synthesize returned None for text={clean_text!r}")

    rate_i: int | None = None
    raw_parts: list[bytes] = []
    total_bytes = 0
    chunk_count = 0
    for idx, c in enumerate(chunk_iter):
        chunk_count += 1
        if chunk_count > MAX_CHUNKS:
            raise ValueError(f"voice.synthesize exceeded maximum chunk count ({MAX_CHUNKS})")
        if rate_i is None:
            rate = getattr(c, "sample_rate", None)
            rate_i = _validate_pos_int("sample_rate", rate, max_val=MAX_SAMPLE_RATE)
        else:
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
    if chunk_count == 0 or rate_i is None:
        raise ValueError(f"voice.synthesize returned no audio chunks for text={clean_text!r}")
    pcm = b"".join(raw_parts)
    if len(pcm) < 2:
        raise ValueError(f"voice.synthesize returned empty PCM for text={clean_text!r}")

    x = np.frombuffer(pcm, dtype=np.int16).astype(np.float32)
    if rate_i == sr_out:
        return x
    n_f = len(x) * float(sr_out) / float(rate_i)
    if not math.isfinite(n_f):
        raise ValueError(f"resampled length overflowed: len={len(x)}, rate={rate_i}, target_sr={sr_out}")
    n = max(1, int(round(n_f)))
    if n * 2 > MAX_PCM_BYTES:
        raise ValueError(f"resampled PCM exceeds maximum {MAX_PCM_BYTES} bytes")
    if len(x) == 1:
        return np.full(n, float(x[0]), dtype=np.float32)
    return np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x).astype(np.float32)


def _atomic_write_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        os.replace(tmp_name, path)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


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
    out = _validate_out_path(out_path)
    sr = _validate_pos_int("target_sr", target_sr, max_val=MAX_SAMPLE_RATE)
    clean_a = _validate_text(phrase_a)
    clean_b = _validate_text(phrase_b)
    if voice is None:
        wl_dir = str(ROOT / "server" / "whisper_loop")
        if wl_dir not in sys.path:
            sys.path.insert(0, wl_dir)
        from piper_tts import load_voice

        voice = load_voice()

    parts = [
        silence(lead_ms, sr),
        speak(voice, clean_a, sr),
        silence(gap_ms, sr),
        speak(voice, clean_b, sr),
        silence(tail_ms, sr),
    ]
    total_samples = sum(len(p) for p in parts)
    if total_samples * 2 > MAX_PCM_BYTES:
        raise ValueError(
            f"combined PCM ({total_samples * 2} bytes) exceeds maximum {MAX_PCM_BYTES} bytes"
        )
    y = np.concatenate(parts)
    pcm = np.clip(y, -32768, 32767).astype(np.int16).tobytes()
    _atomic_write_bytes(out, pcm)
    return out, round(len(y) / float(sr), 2)


def main(argv: Sequence[str] | None = None) -> int:
    if isinstance(argv, (str, bytes, bytearray, memoryview)):
        print("usage: make_synth_pause_clip.py [out_path] (argv must be a sequence of args, not str/bytes)", file=sys.stderr)
        return 2
    args = list(sys.argv[1:] if argv is None else argv)
    if len(args) > 1:
        print(f"usage: make_synth_pause_clip.py [out_path] (got {len(args)} args)", file=sys.stderr)
        return 2
    out_path = args[0] if args else DEFAULT_OUT
    try:
        out, secs = build_synth_pause_clip(out_path)
    except Exception as exc:
        print(f"error: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1
    print(out, secs, "s")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
