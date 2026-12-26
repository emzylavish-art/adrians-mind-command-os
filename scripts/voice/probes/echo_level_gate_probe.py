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
import sys
from pathlib import Path
from typing import Any

import numpy as np

G = 0.2512
DLY = 960
B = 320
SR = 16000
MAX_RT60_S = 60.0
DEFAULT_DUMP = "/tmp/ecdbg.pkl"
DEFAULT_OUT = Path("probe-results/echo_level_gate_probe.json")


def _validate_finite(val: Any, name: str) -> float:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise ValueError(f"{name} must be a finite number, got {val!r}")
    try:
        out = float(val)
    except OverflowError as exc:
        raise ValueError(f"{name} out of float range: {val!r}") from exc
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {val!r}")
    return out


def _validate_int(val: Any, name: str, *, min_value: int) -> int:
    if isinstance(val, bool) or not isinstance(val, int) or val < min_value or val > sys.maxsize:
        raise ValueError(f"{name} must be an int in [{min_value}, {sys.maxsize}], got {val!r}")
    return val


def _as_float64_1d(val: Any, name: str) -> np.ndarray:
    if isinstance(val, (str, bytes, bytearray, memoryview)):
        raise ValueError(f"{name} must be a numeric array, not {type(val).__name__}")
    raw = np.asarray(val)
    if raw.dtype == np.bool_:
        raise ValueError(f"{name} must be numeric, not bool")
    try:
        arr = raw.astype(np.float64).ravel()
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"{name} must be numeric: {exc}") from exc
    if not np.all(np.isfinite(arr)):
        raise ValueError(f"{name} must contain only finite samples")
    return arr


def _has_control_chars(text: str) -> bool:
    return any(ord(ch) < 32 or ord(ch) == 127 for ch in text)


def _validate_path(path: Any, name: str) -> Path:
    if not isinstance(path, (str, os.PathLike)):
        raise ValueError(f"{name} must be a path string or PathLike, got {type(path).__name__}")
    raw = os.fspath(path)
    if not isinstance(raw, str):
        raise ValueError(f"{name} must be a str path, not {type(raw).__name__}")
    if _has_control_chars(raw) or not raw.strip():
        raise ValueError(f"{name} must be a non-empty path without control characters, got {raw!r}")
    return Path(raw)


def _resolve_dump_path(raw: str | None = None) -> str:
    if raw is not None and not isinstance(raw, str):
        raise ValueError(f"VS_ECHO_DUMP_PATH must be a string, got {type(raw).__name__}")
    val = os.environ.get("VS_ECHO_DUMP_PATH") if raw is None else raw
    if val is None:
        return DEFAULT_DUMP
    if _has_control_chars(val):
        raise ValueError(f"VS_ECHO_DUMP_PATH must not contain control characters, got {val!r}")
    stripped = val.strip()
    if not stripped:
        return DEFAULT_DUMP
    return stripped


def _safe_norm(x: np.ndarray) -> float:
    if x.size == 0:
        return 0.0
    scale = float(np.max(np.abs(x)))
    if scale == 0.0 or not math.isfinite(scale):
        return 0.0
    if scale > 1e150 or scale < 1e-150:
        scaled = x / scale
        return scale * math.sqrt(float(scaled @ scaled))
    return math.sqrt(float(x @ x))


def _safe_corr(a: np.ndarray, b: np.ndarray) -> float:
    na = _safe_norm(a)
    nb = _safe_norm(b)
    if na == 0.0 or nb == 0.0 or not math.isfinite(na) or not math.isfinite(nb):
        return 0.0
    if na > 1e150 or nb > 1e150 or na < 1e-150 or nb < 1e-150:
        return abs(float((a / na) @ (b / nb)))
    return abs(float(a @ b)) / (na * nb + 1e-9)


def _load_dump(path: str | Path = DEFAULT_DUMP) -> tuple[np.ndarray, np.ndarray]:
    p = _validate_path(path, "dump_path")
    if not p.is_file():
        raise FileNotFoundError(f"echo dump not found: {p}")
    try:
        with p.open("rb") as fh:
            dump = pickle.load(fh)
    except (pickle.UnpicklingError, EOFError, AttributeError, ImportError, ValueError, TypeError, MemoryError, OverflowError) as exc:
        raise ValueError(f"corrupt echo dump {p}: {exc}") from exc
    if not isinstance(dump, (list, tuple)) or len(dump) == 0:
        raise ValueError("echo dump must be a non-empty sequence of (mic, ref, ...) frames")
    mics, refs = [], []
    for idx, entry in enumerate(dump):
        if not isinstance(entry, (list, tuple)) or len(entry) < 2:
            raise ValueError(f"dump entry {idx} must have at least 2 elements (mic, ref)")
        m = _as_float64_1d(entry[0], f"dump entry {idx} mic")
        r = _as_float64_1d(entry[1], f"dump entry {idx} ref")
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
    rt = _validate_finite(rt60, "rt60")
    if rt <= 0:
        return np.array([1.0], dtype=np.float64)
    if rt > MAX_RT60_S:
        raise ValueError(f"rt60 exceeds maximum {MAX_RT60_S}s: {rt60!r}")
    n_f = SR * rt
    if not math.isfinite(n_f):
        raise ValueError(f"rt60 out of range: {rt60!r}")
    n = max(2, int(n_f))
    t = np.arange(n, dtype=np.float64) / float(SR)
    tail = np.random.default_rng(77).normal(0.0, 1.0, n) * (10.0 ** (-3.0 * t / rt))
    tail[0] = 0.0
    tail_norm = float(np.sqrt((tail ** 2).sum()))
    if tail_norm > 0.0:
        tail *= 0.7 / tail_norm
    tail[0] = 0.7
    total_norm = float(np.sqrt((tail ** 2).sum()))
    return tail / total_norm if total_norm > 0.0 else np.array([1.0], dtype=np.float64)


def fe(x: np.ndarray, frame_size: int = B) -> np.ndarray:
    fs = _validate_int(frame_size, "frame_size", min_value=1)
    arr = _as_float64_1d(x, "x")
    n = arr.size // fs
    if n == 0:
        return np.empty(0, dtype=np.float64)
    return (arr[: n * fs].reshape(n, fs) ** 2).sum(axis=1)


def _compute_doubletalk_shift(user: np.ndarray, refd: np.ndarray, window: int = 100) -> int:
    win = _validate_int(window, "window", min_value=1)
    ue, re_ = fe(user), fe(refd)
    if ue.size == 0 or re_.size == 0:
        return 0
    w = max(1, min(win, int(ue.size), int(re_.size)))
    us = int(np.argmax(np.convolve(ue, np.ones(w, dtype=np.float64), "valid")))
    rs = int(np.argmax(np.convolve(re_, np.ones(w, dtype=np.float64), "valid")))
    return rs - us


def corr_gate(m: np.ndarray, ref: np.ndarray, th: float = 0.6, L: int = 3200, H: int = 6400) -> np.ndarray:
    th_f = _validate_finite(th, "th")
    L_i = _validate_int(L, "L", min_value=0)
    H_i = _validate_int(H, "H", min_value=1)
    m_arr = _as_float64_1d(m, "m")
    r_arr = _as_float64_1d(ref, "ref")
    N = min(m_arr.size, r_arr.size) // B
    g = np.zeros(N, dtype=bool)
    min_m_norm = math.sqrt(B) * 100.0
    for n in range(N):
        a, b = n * B, (n + 1) * B
        mf = m_arr[a:b]
        r_norm = _safe_norm(r_arr[max(0, b - L_i - B) : b])
        m_norm = _safe_norm(mf)
        if r_norm > 1e3 and m_norm > min_m_norm and b - max(H_i, B) - L_i >= 0:
            mh = m_arr[b - H_i : b]
            best = (0.0, 0)
            for lag in range(0, L_i + 1, 16):
                x = r_arr[b - H_i - lag : b - lag]
                c = _safe_corr(mh, x)
                if c > best[0]:
                    best = (c, lag)
            rc = r_arr[a - best[1] : b - best[1]]
            g[n] = _safe_corr(mf, rc) > th_f
    return g


def level_gate(m: np.ndarray, ref: np.ndarray, K: float, tau_ms: float, lag_fr: int = 3) -> np.ndarray:
    K_f = _validate_finite(K, "K")
    if K_f <= 0:
        raise ValueError(f"K must be finite and > 0, got {K!r}")
    tau_f = _validate_finite(tau_ms, "tau_ms")
    if tau_f <= 0:
        raise ValueError(f"tau_ms must be finite and > 0, got {tau_ms!r}")
    lag_i = _validate_int(lag_fr, "lag_fr", min_value=0)
    m_arr = _as_float64_1d(m, "m")
    r_arr = _as_float64_1d(ref, "ref")

    R = fe(r_arr)
    M = fe(m_arr)
    N = min(len(R), len(M))
    env = 0.0
    erl: float | None = None
    g = np.zeros(N, dtype=bool)
    dec = math.exp(-20.0 / tau_f)
    for n in range(N):
        r = float(R[n - lag_i]) if n >= lag_i else 0.0
        env = max(r, env * dec)
        active = env > (1e6 / B * 10.0)  # reference recently loud
        if active and erl is not None and float(M[n]) > B * (100 ** 2):
            g[n] = float(M[n]) < K_f * erl * env
        a, b = n * B, (n + 1) * B
        ref_win = r_arr[max(0, a - lag_i * B - 3200) : b]
        if r > 1e6 and env > 0.0 and ref_win.size > 0 and float(np.abs(m_arr[a:b]).max()) < 0.5 * float(np.abs(ref_win).max()):  # Geigel echo-only
            ratio = float(M[n]) / env
            if math.isfinite(ratio):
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
        payload = json.dumps(out, indent=1, allow_nan=False)
        dest = _validate_path(out_path, "out_path")
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open("w", encoding="utf-8") as fh:
            fh.write(payload)
    return out


def main() -> None:
    run_probe(dump_path=_resolve_dump_path(), out_path=DEFAULT_OUT)


if __name__ == "__main__":
    main()
