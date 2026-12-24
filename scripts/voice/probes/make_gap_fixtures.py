"""Builds gap-length sweep fixtures from fixtures/audio/probe_clip_24k.pcm: two continuously
voiced 400 ms chunks (frames 67-87 and 88-108, every 20 ms frame >= 400 RMS) joined A,gap,B,gap,A,gap,B
with exact zero gaps. Usage: python make_gap_fixtures.py [out_dir] (default /tmp/gaps)."""
from __future__ import annotations

import sys
from pathlib import Path
from typing import Sequence

ROOT = Path(__file__).resolve().parents[3]
DEFAULT_SRC = ROOT / "fixtures" / "audio" / "probe_clip_24k.pcm"
DEFAULT_OUT_DIR = Path("/tmp/gaps")
DEFAULT_GAPS_MS = (120, 160, 200, 240, 280)
FRAME_BYTES = 480 * 2  # one 20 ms frame at 24 kHz, int16
MIN_FRAMES = 108


def build_gap_fixtures(
    src_path: str | Path = DEFAULT_SRC,
    out_dir: str | Path = DEFAULT_OUT_DIR,
    gaps_ms: Sequence[int] = DEFAULT_GAPS_MS,
) -> list[Path]:
    src = Path(src_path)
    if not src.is_file():
        alt = ROOT / src
        if alt.is_file():
            src = alt
        else:
            raise FileNotFoundError(f"source PCM clip not found: {src_path}")
    pcm = src.read_bytes()
    if len(pcm) % 2 != 0:
        raise ValueError(f"source PCM has odd byte length ({len(pcm)}): {src}")
    min_bytes = MIN_FRAMES * FRAME_BYTES
    if len(pcm) < min_bytes:
        raise ValueError(f"source PCM too short ({len(pcm)} bytes < {min_bytes} bytes required): {src}")
    if not gaps_ms:
        raise ValueError("gaps_ms must not be empty")
    for g in gaps_ms:
        if isinstance(g, bool) or not isinstance(g, int) or g <= 0 or g % 20 != 0:
            raise ValueError(f"gap_ms must be a positive multiple of 20, got {g!r}")

    dest = Path(out_dir)
    dest.mkdir(parents=True, exist_ok=True)
    a = pcm[67 * FRAME_BYTES:87 * FRAME_BYTES]
    b = pcm[88 * FRAME_BYTES:108 * FRAME_BYTES]
    written: list[Path] = []
    for g in gaps_ms:
        z = b"\0" * ((g // 20) * FRAME_BYTES)
        target = dest / f"gap{g}.pcm"
        target.write_bytes(a + z + b + z + a + z + b)
        written.append(target)
    return written


def main(argv: Sequence[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    out_dir = args[0] if args else DEFAULT_OUT_DIR
    build_gap_fixtures(DEFAULT_SRC, out_dir)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
