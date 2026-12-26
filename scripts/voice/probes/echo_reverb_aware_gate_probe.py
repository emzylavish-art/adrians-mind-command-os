# Cycle 079: correlation gate against a reverb-aware reference, offline, SIMULATED reverberant echo + double-talk.
# Same mixes as echo_doubletalk_reverb_probe.py. The echo path h is estimated causally by a Wiener fit
# (Welch cross-spectrum / auto-spectrum, 1 s FFT) on the first TRAIN seconds of the mix only; frames are scored
# only after the training span. The gate then correlates the mic with ref*h_est instead of the raw ref.
from __future__ import annotations

import json
import math
import os
import pickle
import sys
import time
from pathlib import Path
from typing import Any

import numpy as np

G = 0.2512
DLY = 960
B = 320
SR = 16000
MAX_RT60_S = 60.0
MAX_NFFT = 1 << 20
DEFAULT_DUMP = "/tmp/ecdbg.pkl"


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


def _parse_train_s(raw: str | None) -> float:
    if isinstance(raw, (bool, bytes, bytearray, memoryview)):
        raise ValueError(f"VS_PROBE_TRAIN_S must be finite and > 0, got {raw!r}")
    if isinstance(raw, str) and _has_control_chars(raw):
        raise ValueError(f"VS_PROBE_TRAIN_S must not contain control characters, got {raw!r}")
    try:
        val = float("4" if raw is None else raw)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"VS_PROBE_TRAIN_S must be finite and > 0, got {raw!r}") from exc
    if not math.isfinite(val) or val <= 0.0:
        raise ValueError(f"VS_PROBE_TRAIN_S must be finite and > 0, got {raw!r}")
    return val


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


def wiener(m: np.ndarray, r: np.ndarray, end: int, nfft: int = 16384, hop: int = 4096, taps: int = 9600) -> np.ndarray:
    end_i = _validate_int(end, "end", min_value=0)
    nfft_i = _validate_int(nfft, "nfft", min_value=1)
    if nfft_i > MAX_NFFT:
        raise ValueError(f"nfft ({nfft_i}) exceeds maximum {MAX_NFFT}")
    hop_i = _validate_int(hop, "hop", min_value=1)
    taps_i = _validate_int(taps, "taps", min_value=1)
    if taps_i > nfft_i:
        raise ValueError(f"taps ({taps_i}) must be <= nfft ({nfft_i})")
    m_arr = _as_float64_1d(m, "m")
    r_arr = _as_float64_1d(r, "r")
    limit = min(end_i, m_arr.size, r_arr.size)
    Sxy = np.zeros(nfft_i // 2 + 1, dtype=np.complex128)
    Sxx = np.zeros(nfft_i // 2 + 1, dtype=np.float64)
    w = np.hanning(nfft_i)
    for s in range(0, limit - nfft_i + 1, hop_i):
        X = np.fft.rfft(w * r_arr[s : s + nfft_i])
        Y = np.fft.rfft(w * m_arr[s : s + nfft_i])
        Sxy += Y * np.conj(X)
        Sxx += np.abs(X) ** 2
    denom = Sxx + 1e-3 * float(Sxx.max()) + 1e-9
    h = np.fft.irfft(Sxy / denom, nfft_i)[:taps_i]
    return h


def gate(
    m: np.ndarray,
    ref: np.ndarray,
    rr: np.ndarray,
    th: float,
    start: int,
    L: int = 3200,
    H: int = 6400,
) -> np.ndarray:
    th_f = _validate_finite(th, "th")
    start_i = _validate_int(start, "start", min_value=0)
    L_i = _validate_int(L, "L", min_value=0)
    H_i = _validate_int(H, "H", min_value=1)
    m_arr = _as_float64_1d(m, "m")
    ref_arr = _as_float64_1d(ref, "ref")
    rr_arr = _as_float64_1d(rr, "rr")
    N = min(m_arr.size, ref_arr.size, rr_arr.size) // B
    g = np.zeros(N, dtype=bool)
    min_m_norm = math.sqrt(B) * 100.0
    for n in range(min(start_i, N), N):
        a, b = n * B, (n + 1) * B
        mf = m_arr[a:b]
        r_norm = _safe_norm(ref_arr[max(0, b - L_i - B) : b])
        m_norm = _safe_norm(mf)
        if r_norm > 1e3 and m_norm > min_m_norm and b - max(H_i, B) - L_i >= 0:
            mh = m_arr[b - H_i : b]
            best = (0.0, 0)
            for lag in range(0, L_i + 1, 16):
                x = rr_arr[b - H_i - lag : b - lag]
                c = _safe_corr(mh, x)
                if c > best[0]:
                    best = (c, lag)
            rc = rr_arr[a - best[1] : b - best[1]]
            g[n] = _safe_corr(mf, rc) > th_f
    return g


def run_probe(
    dump_path: str | Path = DEFAULT_DUMP,
    train_s: float = 4.0,
    out_path: str | Path | None = None,
) -> dict[str, Any]:
    train_f = _validate_finite(train_s, "train_s")
    if train_f <= 0.0 or not math.isfinite(train_f * SR):
        raise ValueError(f"train_s must be finite and > 0, got {train_s!r}")
    mic, ref = _load_dump(dump_path)
    dly = min(DLY, ref.size)
    refd = np.concatenate([np.zeros(dly, dtype=np.float64), ref[: ref.size - dly]])
    user = mic - G * refd
    shift_frames = _compute_doubletalk_shift(user, refd, window=100)
    user_dt = np.roll(user, shift_frames * B)
    tr = int(train_f * SR)
    start = tr // B
    out: dict[str, Any] = {
        "note": (
            "SIMULATED echo and double-talk; audio from real models (cycle-072 dump); "
            "Wiener echo-path fit on first %.0f s only, scoring after it" % train_f
        ),
        "rows": [],
    }
    for rt in (0.0, 0.4, 0.8):
        echo = G * np.convolve(refd, ir(rt))[: refd.size]
        for mode, u in (("orig", user), ("doubletalk", user_dt)):
            m = u + echo
            E, U = fe(echo), fe(u)
            eo = (E > B * (100 ** 2)) & (U < 0.01 * E)
            ud = (U > E) & (E > B * (100 ** 2)) & (U > B * (100 ** 2))
            eo[:start] = False
            ud[:start] = False
            h = wiener(m, ref, tr)
            rr_w = np.convolve(ref, h)[: ref.size]
            for refmode, rr in (("raw", ref), ("wiener", rr_w)):
                for th in (0.6, 0.7, 0.85):
                    t0 = time.monotonic()
                    g = gate(m, ref, rr, th, start)
                    n = len(g)
                    f = lambda mask: round(float(g[mask[:n]].mean()), 3) if mask[:n].any() else None
                    row = {
                        "rt60_ms": int(rt * 1000),
                        "mix": mode,
                        "ref": refmode,
                        "rho": th,
                        "echo_only_n": int(eo[:n].sum()),
                        "echo_only_gated": f(eo),
                        "user_dom_n": int(ud[:n].sum()),
                        "user_dom_gated": f(ud),
                        "ms_per_frame": round(max(0.0, time.monotonic() - t0) / max(1, n - start) * 1000.0, 2),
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
    train_s = _parse_train_s(os.environ.get("VS_PROBE_TRAIN_S", "4"))
    out_path = Path("probe-results/echo_reverb_aware_gate_probe_train%gs.json" % train_s)
    run_probe(dump_path=_resolve_dump_path(), train_s=train_s, out_path=out_path)


if __name__ == "__main__":
    main()
