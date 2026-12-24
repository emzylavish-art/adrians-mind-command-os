# Offline ERLE sweep over a live-dumped run_file echo capture (pickle of (mic, ref, t_cap, t) per 20 ms frame).
# Run from server/whisper_loop with PYTHONPATH=. ; the dump itself is a temporary local instrumentation, not committed.
from __future__ import annotations

import math
import os
import pickle
from pathlib import Path
from typing import Any, Sequence

import numpy as np

DEFAULT_DUMP = "/tmp/ecdbg.pkl"


def _load_dump(path: str | Path = DEFAULT_DUMP) -> list[tuple[np.ndarray, np.ndarray]]:
    p = Path(path)
    if not p.is_file():
        raise FileNotFoundError(f"echo dump not found: {p}")
    with p.open("rb") as fh:
        raw = pickle.load(fh)
    if not isinstance(raw, (list, tuple)) or len(raw) == 0:
        raise ValueError("echo dump must be a non-empty sequence of frames")
    frames: list[tuple[np.ndarray, np.ndarray]] = []
    for idx, entry in enumerate(raw):
        if not isinstance(entry, (list, tuple)) or len(entry) < 2:
            raise ValueError(f"dump entry {idx} must have at least 2 elements (mic, ref)")
        m = np.asarray(entry[0])
        r = np.asarray(entry[1])
        if m.size == 0 or r.size == 0 or m.size != r.size:
            raise ValueError(f"dump entry {idx} has invalid mic/ref lengths: {m.size}, {r.size}")
        if not np.all(np.isfinite(m.astype(np.float64))) or not np.all(np.isfinite(r.astype(np.float64))):
            raise ValueError(f"dump entry {idx} contains non-finite samples")
        frames.append((m, r))
    return frames


def run(g: Any, frames: Sequence[tuple[np.ndarray, np.ndarray]]) -> str:
    ex: list[float] = []
    dt: list[float] = []
    for n, (m, r) in enumerate(frames):
        e = np.asarray(g.process(m, r), dtype=np.float64).ravel()
        mf = np.asarray(m, dtype=np.float64).ravel()
        if e.size != mf.size or not np.all(np.isfinite(e)):
            raise ValueError(f"echo guard returned invalid output at frame {n}")
        if n >= 3:
            prev_r = np.asarray(frames[n - 3][1], dtype=np.float64).ravel()
            if prev_r.size == mf.size and float((prev_r ** 2).sum()) > 1e6:
                st = float(((mf - 0.2512 * prev_r) ** 2).sum()) / max(float((mf ** 2).sum()), 1.0)
                erle = 10.0 * math.log10((float(mf @ mf) + 1.0) / (float(e @ e) + 1.0))
                if st < 0.01:
                    ex.append(erle)
                elif st > 0.5:
                    dt.append(erle)  # double-talk / user-dominated: want ~0 dB, never negative
    ex_arr = np.asarray(ex, dtype=np.float64)
    if ex_arr.size:
        echo_str = (
            f"echo median {float(np.median(ex_arr)):.1f} "
            f"p10 {float(np.percentile(ex_arr, 10)):.1f} "
            f"frac<6dB {float((ex_arr < 6).mean()):.2f}"
        )
    else:
        echo_str = "echo n=0 (n/a)"
    dt_str = f"{min(dt):.2f}" if dt else "n/a"
    return f"{echo_str} | user-dominated min {dt_str}"


def main() -> None:
    import echo_guard as eg

    dump_path = os.environ.get("VS_ECHO_DUMP_PATH", DEFAULT_DUMP)
    frames = _load_dump(dump_path)
    for taps in (120, 400):
        print(taps, "single", run(eg.NlmsEchoGuard(taps_ms=taps), frames))
        print(taps, "dual-old", run(eg.NlmsEchoGuard(taps_ms=taps, dual=True), frames))
        has_copy_erle = "copy_erle" in eg.NlmsEchoGuard.__init__.__code__.co_varnames
        print(
            taps,
            "dual-new",
            run(eg.NlmsEchoGuard(taps_ms=taps, dual=True, copy_ratio=1.0, copy_erle=0.5), frames)
            if has_copy_erle
            else "n/a",
        )


if __name__ == "__main__":
    main()
