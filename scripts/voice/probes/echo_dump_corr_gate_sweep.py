# Offline sweep of the correlation echo gate over a live-dumped run_file capture (/tmp/ecdbg.pkl; dump is temporary local instrumentation).
from __future__ import annotations

import math
import os
import pickle
import time
from pathlib import Path
from typing import Sequence

import numpy as np

B = 320
DEFAULT_DUMP = "/tmp/ecdbg.pkl"


def _load_dump(path: str | Path = DEFAULT_DUMP) -> tuple[list[tuple[np.ndarray, np.ndarray]], np.ndarray, np.ndarray]:
    p = Path(path)
    if not p.is_file():
        raise FileNotFoundError(f"echo dump not found: {p}")
    with p.open("rb") as fh:
        raw = pickle.load(fh)
    if not isinstance(raw, (list, tuple)) or len(raw) == 0:
        raise ValueError("echo dump must be a non-empty sequence of (mic, ref, ...) frames")
    frames: list[tuple[np.ndarray, np.ndarray]] = []
    for idx, entry in enumerate(raw):
        if not isinstance(entry, (list, tuple)) or len(entry) < 2:
            raise ValueError(f"dump entry {idx} must have at least 2 elements (mic, ref)")
        m = np.asarray(entry[0], dtype=np.float64).ravel()
        r = np.asarray(entry[1], dtype=np.float64).ravel()
        if m.size != B or r.size != B:
            raise ValueError(f"dump entry {idx} must have {B}-sample mic and ref frames, got {m.size}, {r.size}")
        if not np.all(np.isfinite(m)) or not np.all(np.isfinite(r)):
            raise ValueError(f"dump entry {idx} contains non-finite samples")
        frames.append((m, r))
    mic = np.concatenate([m for m, _ in frames])
    ref = np.concatenate([r for _, r in frames])
    return frames, mic, ref


def run(
    th: float,
    frames: Sequence[tuple[np.ndarray, np.ndarray]],
    mic: np.ndarray,
    ref: np.ndarray,
    maxlag_ms: float = 200,
    hist_ms: float = 400,
) -> str:
    if not math.isfinite(th):
        raise ValueError(f"th must be finite, got {th!r}")
    if not math.isfinite(maxlag_ms) or maxlag_ms < 0:
        raise ValueError(f"maxlag_ms must be finite and >= 0, got {maxlag_ms!r}")
    if not math.isfinite(hist_ms) or hist_ms <= 0:
        raise ValueError(f"hist_ms must be finite and > 0, got {hist_ms!r}")
    L = int(16 * maxlag_ms)
    H = max(1, int(16 * hist_ms))
    N = len(frames)
    ex: list[float] = []
    ud: list[float] = []
    for n in range(N):
        a, b = n * B, (n + 1) * B
        mf = mic[a:b]
        out = mf
        if (ref[max(0, b - L - B) : b] ** 2).sum() > 1e6 and float(mf @ mf) > B * (100 ** 2):
            # delay: best lag of mic history vs ref history (only past samples: causal)
            mh = mic[max(0, b - H) : b]
            best = (0.0, 0)
            for lag in range(0, L + 1, 16):
                rr = ref[max(0, b - H) - lag : b - lag] if b - H - lag >= 0 else None
                if rr is None or len(rr) != len(mh):
                    continue
                den = math.sqrt(float((mh @ mh) * (rr @ rr))) + 1e-9
                c = abs(float(mh @ rr)) / den
                if c > best[0]:
                    best = (c, lag)
            lag = best[1]
            rc = ref[a - lag : b - lag] if a - lag >= 0 else np.zeros(B, dtype=np.float64)
            rho = abs(float(mf @ rc)) / (math.sqrt(float((mf @ mf) * (rc @ rc))) + 1e-9)
            if rho > th:
                out = mf * 0.1
        if n >= 3 and (frames[n - 3][1] ** 2).sum() > 1e6:
            st = float(((mf - 0.2512 * frames[n - 3][1]) ** 2).sum()) / max(float((mf ** 2).sum()), 1.0)
            red = 10.0 * math.log10((float(mf @ mf) + 1.0) / (float(out @ out) + 1.0))
            if st < 0.01:
                ex.append(red)
            elif st > 0.5:
                ud.append(red)
    ex_arr = np.asarray(ex, dtype=np.float64)
    ud_arr = np.asarray(ud, dtype=np.float64)
    ex_sup = f"{float((ex_arr > 6).mean()):.2f}" if ex_arr.size else "n/a"
    ud_sup = f"{float((ud_arr > 6).mean()):.2f}" if ud_arr.size else "n/a"
    return f"echo-only n={len(ex)} suppressed {ex_sup} | user-dom n={len(ud)} suppressed {ud_sup}"


def main() -> None:
    dump_path = os.environ.get("VS_ECHO_DUMP_PATH", DEFAULT_DUMP)
    frames, mic, ref = _load_dump(dump_path)
    N = max(1, len(frames))
    for th in (0.5, 0.7, 0.85):
        t0 = time.time()
        summary = run(th, frames, mic, ref)
        print(th, summary, f"{(time.time() - t0) / N * 1000.0:.2f} ms/frame")


if __name__ == "__main__":
    main()
