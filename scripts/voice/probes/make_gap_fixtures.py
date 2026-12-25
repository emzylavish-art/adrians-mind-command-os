"""Build 24 kHz s16le gap fixtures from probe_clip_24k.pcm with configurable silence gaps.
Takes two 400 ms speech slices (A and B) and writes A + gap + B + gap + A + gap + B for each gap.
Usage: python make_gap_fixtures.py [out_dir]"""
from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Iterable, Sequence

ROOT = Path(__file__).resolve().parents[3]
DEFAULT_SRC = ROOT / "fixtures" / "audio" / "probe_clip_24k.pcm"
DEFAULT_OUT_DIR = Path("/tmp/gaps")
DEFAULT_GAPS_MS = (120, 160, 200, 240, 280)
FRAME_BYTES = 480 * 2  # one 20 ms frame at 24 kHz, int16
MIN_FRAMES = 108
MAX_GAP_MS = 60_000
MAX_GAPS = 100
MAX_SRC_BYTES = 28_800_000  # 10 min of 24 kHz PCM16 mono


def _validate_path(name: str, value: str | os.PathLike[str]) -> Path:
    if not isinstance(value, (str, os.PathLike)):
        raise ValueError(f"{name} must be a path or str, got {type(value).__name__}")
    raw = os.fspath(value)
    if not isinstance(raw, str) or not raw.strip():
        raise ValueError(f"{name} must not be empty")
    return Path(raw)


def build_gap_fixtures(
    src_path: str | Path = DEFAULT_SRC,
    out_dir: str | Path = DEFAULT_OUT_DIR,
    gaps_ms: Sequence[int] | Iterable[int] = DEFAULT_GAPS_MS,
) -> list[Path]:
    src = _validate_path("src_path", src_path)
    dest = _validate_path("out_dir", out_dir)
    if isinstance(gaps_ms, (str, bytes, bytearray, memoryview)):
        raise ValueError("gaps_ms must be a sequence of positive multiples of 20, not str/bytes")
    try:
        gaps = tuple(gaps_ms)
    except TypeError as exc:
        raise ValueError(f"gaps_ms must be an iterable of ints, got {type(gaps_ms).__name__}") from exc
    if not gaps:
        raise ValueError("gaps_ms must not be empty")
    if len(gaps) > MAX_GAPS:
        raise ValueError(f"gaps_ms length {len(gaps)} exceeds maximum {MAX_GAPS}")
    seen: set[int] = set()
    for g in gaps:
        if isinstance(g, bool) or not isinstance(g, int) or g <= 0 or g % 20 != 0:
            raise ValueError(f"gap_ms must be a positive multiple of 20, got {g!r}")
        if g > MAX_GAP_MS:
            raise ValueError(f"gap_ms {g} exceeds maximum {MAX_GAP_MS}")
        if g in seen:
            raise ValueError(f"duplicate gap_ms: {g}")
        seen.add(g)

    if not src.is_file():
        alt = ROOT / src
        if alt.is_file():
            src = alt
        else:
            raise FileNotFoundError(f"source PCM clip not found: {src_path}")
    file_size = src.stat().st_size
    if file_size > MAX_SRC_BYTES:
        raise ValueError(f"source PCM too large ({file_size} bytes > {MAX_SRC_BYTES} bytes max): {src}")
    pcm = src.read_bytes()
    if len(pcm) % 2 != 0:
        raise ValueError(f"source PCM has odd byte length ({len(pcm)}): {src}")
    min_bytes = MIN_FRAMES * FRAME_BYTES
    if len(pcm) < min_bytes:
        raise ValueError(f"source PCM too short ({len(pcm)} bytes < {min_bytes} bytes required): {src}")

    dest.mkdir(parents=True, exist_ok=True)
    a = pcm[67 * FRAME_BYTES:87 * FRAME_BYTES]
    b = pcm[88 * FRAME_BYTES:108 * FRAME_BYTES]
    written: list[Path] = []
    for g in gaps:
        z = b"\0" * ((g // 20) * FRAME_BYTES)
        target = dest / f"gap{g}.pcm"
        target.write_bytes(a + z + b + z + a + z + b)
        written.append(target)
    return written


def main(argv: Sequence[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if len(args) > 1:
        print(f"usage: make_gap_fixtures.py [out_dir] (got {len(args)} args)", file=sys.stderr)
        return 2
    out_dir = args[0] if args else DEFAULT_OUT_DIR
    try:
        build_gap_fixtures(DEFAULT_SRC, out_dir)
    except Exception as exc:
        print(f"error: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
