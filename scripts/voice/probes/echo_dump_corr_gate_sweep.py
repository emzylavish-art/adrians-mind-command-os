# Offline sweep of the correlation echo gate over a live-dumped run_file capture (/tmp/ecdbg.pkl; dump is temporary local instrumentation).
from __future__ import annotations

import math
import os
import pickle
import time
from pathlib import Path
from typing import Any, Sequence

import numpy as np

B = 320
MAX_WINDOW_MS = 60_000.0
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


def _safe_erle_db(m: np.ndarray, out: np.ndarray) -> float:
    nm = _safe_norm(m)
    no = _safe_norm(out)
    if nm > 1e150 or no > 1e150:
        return 20.0 * (math.log10(max(nm, 1.0)) - math.log10(max(no, 1.0)))
    return 10.0 * math.log10((nm * nm + 1.0) / (no * no + 1.0))


def _safe_residual_ratio(mf: np.ndarray, prev_r: np.ndarray) -> float:
    nm = _safe_norm(mf)
    nr = _safe_norm(prev_r)
    scale = max(nm, nr, 1.0)
    if scale > 1e150:
        diff_n = _safe_norm((mf / scale) - 0.2512 * (prev_r / scale))
        mf_n = nm / scale
        return (diff_n * diff_n) / max(mf_n * mf_n, 1e-300)
    diff_n = _safe_norm(mf - 0.2512 * prev_r)
    return (diff_n * diff_n) / max(nm * nm, 1.0)


def _load_dump(path: str | Path = DEFAULT_DUMP) -> tuple[list[tuple[np.ndarray, np.ndarray]], np.ndarray, np.ndarray]:
    p = _validate_path(path, "dump_path")
    if not p.is_file():
        raise FileNotFoundError(f"echo dump not found: {p}")
    try:
        with p.open("rb") as fh:
            raw = pickle.load(fh)
    except (pickle.UnpicklingError, EOFError, AttributeError, ImportError, ValueError, TypeError, MemoryError, OverflowError) as exc:
        raise ValueError(f"corrupt echo dump {p}: {exc}") from exc
    if not isinstance(raw, (list, tuple)) or len(raw) == 0:
        raise ValueError("echo dump must be a non-empty sequence of (mic, ref, ...) frames")
    frames: list[tuple[np.ndarray, np.ndarray]] = []
    for idx, entry in enumerate(raw):
        if not isinstance(entry, (list, tuple)) or len(entry) < 2:
            raise ValueError(f"dump entry {idx} must have at least 2 elements (mic, ref)")
        m = _as_float64_1d(entry[0], f"dump entry {idx} mic")
        r = _as_float64_1d(entry[1], f"dump entry {idx} ref")
        if m.size != B or r.size != B:
            raise ValueError(f"dump entry {idx} must have {B}-sample mic and ref frames, got {m.size}, {r.size}")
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
    th_f = _validate_finite(th, "th")
    maxlag_f = _validate_finite(maxlag_ms, "maxlag_ms")
    if maxlag_f < 0 or maxlag_f > MAX_WINDOW_MS:
        raise ValueError(f"maxlag_ms must be in [0, {MAX_WINDOW_MS}], got {maxlag_ms!r}")
    hist_f = _validate_finite(hist_ms, "hist_ms")
    if hist_f <= 0 or hist_f > MAX_WINDOW_MS:
        raise ValueError(f"hist_ms must be in (0, {MAX_WINDOW_MS}], got {hist_ms!r}")
    if isinstance(frames, (str, bytes, bytearray, memoryview)):
        raise ValueError("frames must be a sequence of (mic, ref) tuples, not str/bytes")
    try:
        frame_list = list(frames)
    except TypeError as exc:
        raise ValueError(f"frames must be iterable, got {type(frames).__name__}") from exc
    mic_arr = _as_float64_1d(mic, "mic")
    ref_arr = _as_float64_1d(ref, "ref")
    N = len(frame_list)
    if mic_arr.size < N * B or ref_arr.size < N * B:
        raise ValueError(f"mic ({mic_arr.size}) and ref ({ref_arr.size}) must have at least {N * B} samples for {N} frames")

    l_f = 16.0 * maxlag_f
    h_f = 16.0 * hist_f
    if not math.isfinite(l_f) or not math.isfinite(h_f):
        raise ValueError(f"maxlag_ms/hist_ms out of range: maxlag_ms={maxlag_ms!r}, hist_ms={hist_ms!r}")
    L = int(l_f)
    H = max(1, int(h_f))
    ex: list[float] = []
    ud: list[float] = []
    min_m_norm = math.sqrt(B) * 100.0
    for n in range(N):
        a, b = n * B, (n + 1) * B
        mf = mic_arr[a:b]
        out = mf
        r_norm = _safe_norm(ref_arr[max(0, b - L - B) : b])
        m_norm = _safe_norm(mf)
        if r_norm > 1e3 and m_norm > min_m_norm:
            # delay: best lag of mic history vs ref history (only past samples: causal)
            mh = mic_arr[max(0, b - H) : b]
            best = (0.0, 0)
            for lag in range(0, L + 1, 16):
                rr = ref_arr[max(0, b - H) - lag : b - lag] if b - H - lag >= 0 else None
                if rr is None or len(rr) != len(mh):
                    continue
                c = _safe_corr(mh, rr)
                if c > best[0]:
                    best = (c, lag)
            lag = best[1]
            rc = ref_arr[a - lag : b - lag] if a - lag >= 0 else np.zeros(B, dtype=np.float64)
            rho = _safe_corr(mf, rc)
            if rho > th_f:
                out = mf * 0.1
        if n >= 3:
            entry_prev = frame_list[n - 3]
            if not isinstance(entry_prev, (list, tuple)) or len(entry_prev) < 2:
                raise ValueError(f"frame {n - 3} must have at least 2 elements (mic, ref)")
            prev_r = _as_float64_1d(entry_prev[1], f"frame {n - 3} ref")
            if prev_r.size != B:
                raise ValueError(f"frame {n - 3} ref must be finite and {B} samples long")
            if _safe_norm(prev_r) > 1e3:
                st = _safe_residual_ratio(mf, prev_r)
                red = _safe_erle_db(mf, out)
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
    frames, mic, ref = _load_dump(_resolve_dump_path())
    N = max(1, len(frames))
    for th in (0.5, 0.7, 0.85):
        t0 = time.monotonic()
        summary = run(th, frames, mic, ref)
        print(th, summary, f"{max(0.0, time.monotonic() - t0) / N * 1000.0:.2f} ms/frame")


if __name__ == "__main__":
    main()
