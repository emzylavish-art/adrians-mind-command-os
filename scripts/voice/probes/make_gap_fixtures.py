"""Build 24 kHz s16le gap fixtures from probe_clip_24k.pcm with configurable silence gaps.
Takes two 400 ms speech slices (A and B) and writes A + gap + B + gap + A + gap + B for each gap.
Usage: python make_gap_fixtures.py [out_dir]"""
from __future__ import annotations

import os
import re
import sys
import tempfile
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
MAX_PATH_CHARS = 4096
MAX_TOTAL_OUT_BYTES = 128 * 1024 * 1024  # 128 MiB aggregate output cap

_CTRL_RE = re.compile(r"[\x00-\x1f\x7f]")


def _validate_path(name: str, value: str | os.PathLike[str]) -> Path:
    if not isinstance(value, (str, os.PathLike)):
        raise ValueError(f"{name} must be a path or str, got {type(value).__name__}")
    raw = os.fspath(value)
    if not isinstance(raw, str) or not raw.strip():
        raise ValueError(f"{name} must not be empty")
    if len(raw) > MAX_PATH_CHARS:
        raise ValueError(f"{name} exceeds maximum length ({len(raw)} > {MAX_PATH_CHARS})")
    if _CTRL_RE.search(raw):
        raise ValueError(f"{name} must not contain NUL or ASCII control characters")
    return Path(raw)


def _atomic_write_bytes(path: Path, data: bytes) -> None:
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
        gap_iter = iter(gaps_ms)
    except TypeError as exc:
        raise ValueError(f"gaps_ms must be an iterable of ints, got {type(gaps_ms).__name__}") from exc

    gaps: list[int] = []
    seen: set[int] = set()
    for g in gap_iter:
        if len(gaps) >= MAX_GAPS:
            raise ValueError(f"gaps_ms length exceeds maximum {MAX_GAPS}")
        if isinstance(g, bool) or not isinstance(g, int) or g <= 0 or g % 20 != 0:
            raise ValueError(f"gap_ms must be a positive multiple of 20, got {g!r}")
        if g > MAX_GAP_MS:
            raise ValueError(f"gap_ms {g} exceeds maximum {MAX_GAP_MS}")
        if g in seen:
            raise ValueError(f"duplicate gap_ms: {g}")
        seen.add(g)
        gaps.append(g)
    if not gaps:
        raise ValueError("gaps_ms must not be empty")

    if dest.exists() and not dest.is_dir():
        raise ValueError(f"out_dir exists and is not a directory: {dest}")

    # Pre-check aggregate output size before reading or writing anything.
    slice_bytes = 20 * FRAME_BYTES  # 400 ms slice
    total_out_bytes = sum(4 * slice_bytes + 3 * ((g // 20) * FRAME_BYTES) for g in gaps)
    if total_out_bytes > MAX_TOTAL_OUT_BYTES:
        raise ValueError(
            f"total fixture output ({total_out_bytes} bytes) exceeds maximum {MAX_TOTAL_OUT_BYTES} bytes"
        )

    if not src.is_file():
        alt = ROOT / src
        if alt.is_file():
            src = alt
        else:
            raise FileNotFoundError(f"source PCM clip not found: {src_path}")
    file_size = src.stat().st_size
    if file_size > MAX_SRC_BYTES:
        raise ValueError(f"source PCM too large ({file_size} bytes > {MAX_SRC_BYTES} bytes max): {src}")
    with src.open("rb") as fh:
        pcm = fh.read(MAX_SRC_BYTES + 1)
    if len(pcm) > MAX_SRC_BYTES:
        raise ValueError(f"source PCM too large (>{MAX_SRC_BYTES} bytes max): {src}")
    if len(pcm) % 2 != 0:
        raise ValueError(f"source PCM has odd byte length ({len(pcm)}): {src}")
    min_bytes = MIN_FRAMES * FRAME_BYTES
    if len(pcm) < min_bytes:
        raise ValueError(f"source PCM too short ({len(pcm)} bytes < {min_bytes} bytes required): {src}")

    dest.mkdir(parents=True, exist_ok=True)
    for g in gaps:
        target = dest / f"gap{g}.pcm"
        if target.exists() and not target.is_file():
            raise ValueError(f"target fixture path exists and is not a regular file: {target}")

    a = pcm[67 * FRAME_BYTES:87 * FRAME_BYTES]
    b = pcm[88 * FRAME_BYTES:108 * FRAME_BYTES]
    written: list[Path] = []
    for g in gaps:
        z = b"\0" * ((g // 20) * FRAME_BYTES)
        target = dest / f"gap{g}.pcm"
        _atomic_write_bytes(target, a + z + b + z + a + z + b)
        written.append(target)
    return written


def main(argv: Sequence[str] | None = None) -> int:
    if isinstance(argv, (str, bytes, bytearray, memoryview)):
        print("usage: make_gap_fixtures.py [out_dir] (argv must be a sequence of args, not str/bytes)", file=sys.stderr)
        return 2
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
