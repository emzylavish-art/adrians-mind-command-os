# Cycle 081: echo LEVEL gate, offline, SIMULATED reverberant echo + double-talk (same mixes as cycle 078).
# Predicted echo energy per frame = ERL x a reverb-smoothed envelope of reference energy (peak-hold with decay TAU over
# the frames delayed by the estimated lag). ERL is learned causally as a slow running average of mic/ref energy
# ratio on frames passing a Geigel echo-only test. A frame is gated (treated as echo) while the reference is active
# unless its energy exceeds K x predicted echo. Also reports the OR with the cycle-075 raw correlation gate (rho 0.6).
# Echo and double-talk are simulated; audio is from real models.
from __future__ import annotations

import json
import math
import os
import pickle
from pathlib import Path
from typing import Any

import numpy as np

G = 0.2512
DLY = 960
B = 320
SR = 16000
DEFAULT_DUMP = "/tmp/ecdbg.pkl"
DEFAULT_OUT = Path("probe-results/echo_level_gate_probe.json")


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


def corr_gate(m: np.ndarray, ref: np.ndarray, th: float = 0.6, L: int = 3200, H: int = 6400) -> np.ndarray:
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
                x = r_arr[b - H - lag : b - lag]
                c = abs(float(mh @ x)) / (math.sqrt(float((mh @ mh) * (x @ x))) + 1e-9)
                if c > best[0]:
                    best = (c, lag)
            rc = r_arr[a - best[1] : b - best[1]]
            g[n] = abs(float(mf @ rc)) / (math.sqrt(float((mf @ mf) * (rc @ rc))) + 1e-9) > th
    return g


def level_gate(m: np.ndarray, ref: np.ndarray, K: float, tau_ms: float, lag_fr: int = 3) -> np.ndarray:
    if not math.isfinite(K) or K <= 0:
        raise ValueError(f"K must be finite and > 0, got {K!r}")
    if not math.isfinite(tau_ms) or tau_ms <= 0:
        raise ValueError(f"tau_ms must be finite and > 0, got {tau_ms!r}")
    if lag_fr < 0:
        raise ValueError(f"lag_fr must be >= 0, got {lag_fr!r}")
    m_arr = np.asarray(m, dtype=np.float64).ravel()
    r_arr = np.asarray(ref, dtype=np.float64).ravel()
    if not np.all(np.isfinite(m_arr)) or not np.all(np.isfinite(r_arr)):
        raise ValueError("m and ref must contain only finite samples")

    R = fe(r_arr)
    M = fe(m_arr)
    N = min(len(R), len(M))
    env = 0.0
    erl: float | None = None
    g = np.zeros(N, dtype=bool)
    dec = math.exp(-20.0 / tau_ms)
    for n in range(N):
        r = float(R[n - lag_fr]) if n >= lag_fr else 0.0
        env = max(r, env * dec)
        active = env > (1e6 / B * 10.0)  # reference recently loud
        if active and erl is not None and float(M[n]) > B * (100 ** 2):
            g[n] = float(M[n]) < K * erl * env
        a, b = n * B, (n + 1) * B
        ref_win = r_arr[max(0, a - lag_fr * B - 3200) : b]
        if r > 1e6 and env > 0.0 and ref_win.size > 0 and float(np.abs(m_arr[a:b]).max()) < 0.5 * float(np.abs(ref_win).max()):  # Geigel echo-only
            ratio = float(M[n]) / env
            erl = ratio if erl is None else 0.95 * erl + 0.05 * ratio
    return g


def run_probe(dump_path: str | Path = DEFAULT_DUMP, out_path: str | Path | None = DEFAULT_OUT) -> dict[str, Any]:
    mic, ref = _load_dump(dump_path)
    dly = min(DLY, ref.size)
    refd = np.concatenate([np.zeros(dly, dtype=np.float64), ref[: ref.size - dly]])
    user = mic - G * refd
    shift_frames = _compute_doubletalk_shift(user, refd, window=100)
    user_dt = np.roll(user, shift_frames * B)
    out: dict[str, Any] = {
        "note": "SIMULATED echo and double-talk; audio from real models (cycle-072 dump); level gate with causal ERL",
        "rows": [],
    }
    for rt in (0.0, 0.4, 0.8):
        echo = G * np.convolve(refd, ir(rt))[: refd.size]
        for mode, u in (("orig", user), ("doubletalk", user_dt)):
            m = u + echo
            E, U = fe(echo), fe(u)
            eo = (E > B * (100 ** 2)) & (U < 0.01 * E)
            ud = (U > E) & (E > B * (100 ** 2)) & (U > B * (100 ** 2))
            cg = corr_gate(m, ref)
            for tau in (200, 500):
                for K in (2, 4, 8):
                    lg = level_gate(m, ref, K, tau)
                    for name, g in (("level", lg), ("level_or_corr", lg | cg[: len(lg)])):
                        f = lambda k: round(float(g[k[: len(g)]].mean()), 3) if k[: len(g)].any() else None
                        row = {
                            "rt60_ms": int(rt * 1000),
                            "mix": mode,
                            "gate": name,
                            "tau_ms": tau,
                            "K": K,
                            "echo_only_n": int(eo[: len(g)].sum()),
                            "echo_only_gated": f(eo),
                            "user_dom_n": int(ud[: len(g)].sum()),
                            "user_dom_gated": f(ud),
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
