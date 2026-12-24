# Cycle 080: correlation gate against an ADAPTIVE echo estimate, offline, SIMULATED reverberant echo + double-talk.
# Partitioned-block frequency-domain NLMS (block 320 = one 20 ms frame, FFT 640, P partitions covering TAIL ms),
# causal: each frame's echo estimate uses only past/current reference, and the filter updates after the frame is scored.
# Adaptation freezes on a Geigel double-talk test (mic peak > 0.5x recent reference peak). A first version froze on
# mic > 4x predicted echo, which never let the empty filter start learning (all echo-only gating < 8%). Gate: corr(mic, y_hat) > rho.
# Same mixes as echo_doubletalk_reverb_probe.py. Echo and double-talk are simulated; audio is from real models.
from __future__ import annotations

import json
import math
import os
import pickle
import time
from pathlib import Path
from typing import Any, Sequence

import numpy as np

G = 0.2512
DLY = 960
B = 320
SR = 16000
DEFAULT_DUMP = "/tmp/ecdbg.pkl"
DEFAULT_OUT = Path("probe-results/echo_fdaf_gate_probe.json")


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
        if m.size == 0 or r.size == 0 or m.size != r.size:
            raise ValueError(f"dump entry {idx} has invalid mic/ref lengths: {m.size}, {r.size}")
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
    return (arr[: n * frame_size].reshape(n, frame_size) ** 2).sum(axis=1)


def _compute_doubletalk_shift(user: np.ndarray, refd: np.ndarray, window: int = 100) -> int:
    ue, re_ = fe(user), fe(refd)
    if ue.size == 0 or re_.size == 0:
        return 0
    w = max(1, min(window, int(ue.size), int(re_.size)))
    us = int(np.argmax(np.convolve(ue, np.ones(w, dtype=np.float64), "valid")))
    rs = int(np.argmax(np.convolve(re_, np.ones(w, dtype=np.float64), "valid")))
    return rs - us


def fdaf_gate(
    m: np.ndarray,
    ref: np.ndarray,
    ths: Sequence[float],
    tail_ms: float,
    mu: float = 0.5,
    warm: int = 50,
) -> dict[float, np.ndarray]:
    if not math.isfinite(tail_ms) or tail_ms <= 0:
        raise ValueError(f"tail_ms must be finite and > 0, got {tail_ms!r}")
    if not math.isfinite(mu) or not (0.0 < mu <= 2.0):
        raise ValueError(f"mu must be in (0, 2], got {mu!r}")
    if warm < 0:
        raise ValueError(f"warm must be >= 0, got {warm!r}")
    for th in ths:
        if not math.isfinite(th):
            raise ValueError(f"threshold must be finite, got {th!r}")
    m_arr = np.asarray(m, dtype=np.float64).ravel()
    r_arr = np.asarray(ref, dtype=np.float64).ravel()
    if not np.all(np.isfinite(m_arr)) or not np.all(np.isfinite(r_arr)):
        raise ValueError("m and ref must contain only finite samples")

    P = max(1, int(math.ceil(tail_ms * 16.0 / B)))
    N = min(m_arr.size, r_arr.size) // B
    W = np.zeros((P, B + 1), dtype=np.complex128)
    X = np.zeros((P, B + 1), dtype=np.complex128)
    pw = np.full(B + 1, 1e3, dtype=np.float64)
    rho = np.zeros(N, dtype=np.float64)
    prev = np.zeros(B, dtype=np.float64)
    for n in range(N):
        a, b = n * B, (n + 1) * B
        r = r_arr[a:b]
        X = np.roll(X, 1, 0)
        X[0] = np.fft.rfft(np.concatenate([prev, r]))
        prev = r
        y = np.fft.irfft((W * X).sum(0))[B:]
        mf = m_arr[a:b]
        e = mf - y
        if (r_arr[max(0, b - 3520) : b] ** 2).sum() > 1e6 and float(mf @ mf) > B * (100 ** 2) and n >= warm:
            rho[n] = abs(float(mf @ y)) / (math.sqrt(float((mf @ mf) * (y @ y))) + 1e-9)
        pw = 0.9 * pw + 0.1 * (np.abs(X[0]) ** 2)
        ref_win = r_arr[max(0, b - P * B) : b]
        if ref_win.size > 0 and float(np.abs(mf).max()) < 0.5 * float(np.abs(ref_win).max()):  # Geigel double-talk hold
            E = np.fft.rfft(np.concatenate([np.zeros(B, dtype=np.float64), e]))
            for p in range(P):
                g = np.fft.irfft(np.conj(X[p]) * E / (P * pw + 1e-6))
                g[B:] = 0.0
                W[p] += mu * np.fft.rfft(g)
    return {th: rho > th for th in ths}


def run_probe(dump_path: str | Path = DEFAULT_DUMP, out_path: str | Path | None = DEFAULT_OUT) -> dict[str, Any]:
    mic, ref = _load_dump(dump_path)
    dly = min(DLY, ref.size)
    refd = np.concatenate([np.zeros(dly, dtype=np.float64), ref[: ref.size - dly]])
    user = mic - G * refd
    shift_frames = _compute_doubletalk_shift(user, refd, window=100)
    user_dt = np.roll(user, shift_frames * B)
    warm = 50
    out: dict[str, Any] = {
        "note": "SIMULATED echo and double-talk; audio from real models (cycle-072 dump); adaptive PB-FDAF echo estimate, scoring after 1 s warm-up",
        "rows": [],
    }
    for rt in (0.0, 0.4, 0.8):
        echo = G * np.convolve(refd, ir(rt))[: refd.size]
        for mode, u in (("orig", user), ("doubletalk", user_dt)):
            m = u + echo
            E, U = fe(echo), fe(u)
            eo = (E > B * (100 ** 2)) & (U < 0.01 * E)
            ud = (U > E) & (E > B * (100 ** 2)) & (U > B * (100 ** 2))
            eo[:warm] = False
            ud[:warm] = False
            for tail in (200, 500, 900):
                t0 = time.time()
                gs = fdaf_gate(m, ref, (0.6, 0.7, 0.85), tail, warm=warm)
                dt = (time.time() - t0) / max(1, len(E)) * 1000.0
                for th, g in gs.items():
                    n = len(g)
                    f = lambda k: round(float(g[k[:n]].mean()), 3) if k[:n].any() else None
                    row = {
                        "rt60_ms": int(rt * 1000),
                        "mix": mode,
                        "tail_ms": tail,
                        "rho": th,
                        "echo_only_n": int(eo[:n].sum()),
                        "echo_only_gated": f(eo),
                        "user_dom_n": int(ud[:n].sum()),
                        "user_dom_gated": f(ud),
                        "ms_per_frame": round(dt, 2),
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
