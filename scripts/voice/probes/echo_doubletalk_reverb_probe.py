# Offline double-talk check of the correlation echo gate under SIMULATED reverberant echo (cycle 078).
# Input: /tmp/ecdbg.pkl (cycle-072 live run_file dump: mic = user + 0.2512*ref delayed 60 ms, ref = playback).
# User speech is recovered from the dump, then remixed with (a) reverberant echo built like loop.py's
# VS_SIM_ECHO_RT60_MS and (b) the user audio time-shifted onto playback so real double-talk frames exist.
# Ground-truth labels come from the known components. Echo and double-talk are simulated; audio is from real models.
from __future__ import annotations

import json
import math
import os
import pickle
import time
from pathlib import Path
from typing import Any

import numpy as np

G = 0.2512
DLY = 960
B = 320
SR = 16000
DEFAULT_DUMP = "/tmp/ecdbg.pkl"
DEFAULT_OUT = Path("probe-results/echo_doubletalk_reverb_probe.json")


def _load_dump(path: str | Path = DEFAULT_DUMP) -> tuple[np.ndarray, np.ndarray]:
    p = Path(path)
    if not p.is_file():
        raise FileNotFoundError(f"echo dump not found: {p}")
    with p.open("rb") as fh:
        dump = pickle.load(fh)
    if not isinstance(dump, (list, tuple)) or len(dump) == 0:
        raise ValueError("echo dump must be a non-empty sequence of (mic, ref, ...) frames")
    mics, refs = [], []
    for idx, entry in enumerate(dump):
        if not isinstance(entry, (list, tuple)) or len(entry) < 2:
            raise ValueError(f"dump entry {idx} must have at least 2 elements (mic, ref)")
        m = np.asarray(entry[0], dtype=np.float64).ravel()
        r = np.asarray(entry[1], dtype=np.float64).ravel()
        if m.size == 0 or r.size == 0:
            raise ValueError(f"dump entry {idx} has empty mic or ref frame")
        if m.size != r.size:
            raise ValueError(f"dump entry {idx} mic/ref length mismatch: {m.size} != {r.size}")
        mics.append(m)
        refs.append(r)
    mic = np.concatenate(mics)
    ref = np.concatenate(refs)
    if mic.size < B or not np.all(np.isfinite(mic)) or not np.all(np.isfinite(ref)):
        raise ValueError("mic and ref must be finite and at least one 320-sample frame long")
    return mic, ref


def ir(rt60: float) -> np.ndarray:
    if not isinstance(rt60, (int, float)) or isinstance(rt60, bool) or not math.isfinite(rt60):
        raise ValueError(f"rt60 must be finite, got {rt60!r}")
    if rt60 <= 0:
        return np.array([1.0], dtype=np.float64)
    n = max(2, int(SR * rt60))
    t = np.arange(n, dtype=np.float64) / float(SR)
    tail = np.random.default_rng(77).normal(0.0, 1.0, n) * (10.0 ** (-3.0 * t / rt60))
    tail[0] = 0.0
    tail_norm = float(np.sqrt((tail ** 2).sum()))
    if tail_norm > 0.0:
        tail *= 0.7 / tail_norm
    tail[0] = 0.7
    total_norm = float(np.sqrt((tail ** 2).sum()))
    return tail / total_norm if total_norm > 0.0 else np.array([1.0], dtype=np.float64)


def fe(x: np.ndarray, frame_size: int = B) -> np.ndarray:
    if frame_size <= 0:
        raise ValueError(f"frame_size must be positive, got {frame_size}")
    arr = np.asarray(x, dtype=np.float64).ravel()
    n = arr.size // frame_size
    if n == 0:
        return np.empty(0, dtype=np.float64)
    frames = arr[: n * frame_size].reshape(n, frame_size)
    return (frames ** 2).sum(axis=1)


def _compute_doubletalk_shift(user: np.ndarray, refd: np.ndarray, window: int = 100, frame_size: int = B) -> int:
    ue, re_ = fe(user, frame_size), fe(refd, frame_size)
    if ue.size == 0 or re_.size == 0:
        return 0
    w = max(1, min(window, int(ue.size), int(re_.size)))
    us = int(np.argmax(np.convolve(ue, np.ones(w, dtype=np.float64), "valid")))
    rs = int(np.argmax(np.convolve(re_, np.ones(w, dtype=np.float64), "valid")))
    return rs - us


def gate_frames(m: np.ndarray, ref: np.ndarray, th: float, L: int = 3200, H: int = 6400) -> np.ndarray:
    if not math.isfinite(th):
        raise ValueError(f"th must be finite, got {th!r}")
    if L < 0 or H <= 0:
        raise ValueError(f"L must be >= 0 and H > 0, got L={L}, H={H}")
    m_arr = np.asarray(m, dtype=np.float64).ravel()
    r_arr = np.asarray(ref, dtype=np.float64).ravel()
    if not np.all(np.isfinite(m_arr)) or not np.all(np.isfinite(r_arr)):
        raise ValueError("m and ref must contain only finite samples")
    N = min(m_arr.size, r_arr.size) // B
    g = np.zeros(N, dtype=bool)
    for n in range(N):
        a, b = n * B, (n + 1) * B
        mf = m_arr[a:b]
        if (r_arr[max(0, b - L - B) : b] ** 2).sum() > 1e6 and float(mf @ mf) > B * (100 ** 2) and b - H - L >= 0:
            mh = m_arr[b - H : b]
            best = (0.0, 0)
            for lag in range(0, L + 1, 16):
                rr = r_arr[b - H - lag : b - lag]
                c = abs(float(mh @ rr)) / (math.sqrt(float((mh @ mh) * (rr @ rr))) + 1e-9)
                if c > best[0]:
                    best = (c, lag)
            lag = best[1]
            rc = r_arr[a - lag : b - lag]
            g[n] = abs(float(mf @ rc)) / (math.sqrt(float((mf @ mf) * (rc @ rc))) + 1e-9) > th
    return g


def run_probe(dump_path: str | Path = DEFAULT_DUMP, out_path: str | Path | None = DEFAULT_OUT) -> dict[str, Any]:
    mic, ref = _load_dump(dump_path)
    dly = min(DLY, ref.size)
    refd = np.concatenate([np.zeros(dly, dtype=np.float64), ref[: ref.size - dly]])
    user = mic - G * refd
    shift_frames = _compute_doubletalk_shift(user, refd, window=100, frame_size=B)
    user_dt = np.roll(user, shift_frames * B)
    out: dict[str, Any] = {
        "note": "SIMULATED echo and double-talk; audio from real models (cycle-072 dump)",
        "frames": int(mic.size // B),
        "shift_frames": int(shift_frames),
        "rows": [],
    }
    for rt in (0.0, 0.4):
        echo = G * np.convolve(refd, ir(rt))[: refd.size]
        for mode, u in (("orig", user), ("doubletalk", user_dt)):
            m = u + echo
            E, U = fe(echo), fe(u)
            eo = (E > B * (100 ** 2)) & (U < 0.01 * E)
            ud = (U > E) & (E > B * (100 ** 2)) & (U > B * (100 ** 2))
            for th in (0.5, 0.6, 0.7, 0.85):
                t0 = time.time()
                g = gate_frames(m, ref, th)
                n = len(g)
                row = {
                    "rt60_ms": int(rt * 1000),
                    "mix": mode,
                    "rho": th,
                    "echo_only_n": int(eo[:n].sum()),
                    "echo_only_gated": round(float(g[eo[:n]].mean()), 3) if eo[:n].any() else None,
                    "user_dom_n": int(ud[:n].sum()),
                    "user_dom_gated": round(float(g[ud[:n]].mean()), 3) if ud[:n].any() else None,
                    "ms_per_frame": round((time.time() - t0) / max(1, n) * 1000.0, 2),
                }
                out["rows"].append(row)
                print(row, flush=True)
    if out_path is not None:
        dest = Path(out_path)
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open("w", encoding="utf-8") as fh:
            json.dump(out, fh, indent=1, allow_nan=False)
    return out


def main() -> None:
    dump_path = os.environ.get("VS_ECHO_DUMP_PATH", DEFAULT_DUMP)
    run_probe(dump_path=dump_path, out_path=DEFAULT_OUT)


if __name__ == "__main__":
    main()
