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


def _safe_erle_db(m: np.ndarray, e: np.ndarray) -> float:
    nm = _safe_norm(m)
    ne = _safe_norm(e)
    if nm > 1e150 or ne > 1e150:
        return 20.0 * (math.log10(max(nm, 1.0)) - math.log10(max(ne, 1.0)))
    return 10.0 * math.log10((nm * nm + 1.0) / (ne * ne + 1.0))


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


def _load_dump(path: str | Path = DEFAULT_DUMP) -> list[tuple[np.ndarray, np.ndarray]]:
    p = _validate_path(path, "dump_path")
    if not p.is_file():
        raise FileNotFoundError(f"echo dump not found: {p}")
    try:
        with p.open("rb") as fh:
            raw = pickle.load(fh)
    except (pickle.UnpicklingError, EOFError, AttributeError, ImportError, ValueError, TypeError, MemoryError, OverflowError) as exc:
        raise ValueError(f"corrupt echo dump {p}: {exc}") from exc
    if not isinstance(raw, (list, tuple)) or len(raw) == 0:
        raise ValueError("echo dump must be a non-empty sequence of frames")
    frames: list[tuple[np.ndarray, np.ndarray]] = []
    for idx, entry in enumerate(raw):
        if not isinstance(entry, (list, tuple)) or len(entry) < 2:
            raise ValueError(f"dump entry {idx} must have at least 2 elements (mic, ref)")
        if isinstance(entry[0], (str, bytes, bytearray, memoryview)) or isinstance(entry[1], (str, bytes, bytearray, memoryview)):
            raise ValueError(f"dump entry {idx} must be numeric, not str/bytes")
        m = np.asarray(entry[0])
        r = np.asarray(entry[1])
        if m.dtype == np.bool_ or r.dtype == np.bool_:
            raise ValueError(f"dump entry {idx} must be numeric, not bool")
        if m.size == 0 or r.size == 0 or m.size != r.size:
            raise ValueError(f"dump entry {idx} has invalid mic/ref lengths: {m.size}, {r.size}")
        try:
            mf = m.astype(np.float64).ravel()
            rf = r.astype(np.float64).ravel()
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError(f"dump entry {idx} must be numeric: {exc}") from exc
        if not np.all(np.isfinite(mf)) or not np.all(np.isfinite(rf)):
            raise ValueError(f"dump entry {idx} contains non-finite samples")
        frames.append((m, r))
    return frames


def run(g: Any, frames: Sequence[tuple[np.ndarray, np.ndarray]]) -> str:
    process = getattr(g, "process", None)
    if not callable(process):
        raise ValueError("echo guard must expose a callable process(mic, ref) method")
    if isinstance(frames, (str, bytes, bytearray, memoryview)):
        raise ValueError("frames must be a sequence of (mic, ref) tuples, not str/bytes")
    try:
        frame_list = list(frames)
    except TypeError as exc:
        raise ValueError(f"frames must be iterable, got {type(frames).__name__}") from exc
    ex: list[float] = []
    dt: list[float] = []
    for n, entry in enumerate(frame_list):
        if not isinstance(entry, (list, tuple)) or len(entry) < 2:
            raise ValueError(f"frame {n} must have at least 2 elements (mic, ref)")
        m, r = entry[0], entry[1]
        if isinstance(m, (str, bytes, bytearray, memoryview)) or isinstance(r, (str, bytes, bytearray, memoryview)):
            raise ValueError(f"frame {n} must be numeric, not str/bytes")
        m_raw = np.asarray(m)
        r_raw = np.asarray(r)
        if m_raw.dtype == np.bool_ or r_raw.dtype == np.bool_:
            raise ValueError(f"frame {n} must be numeric, not bool")
        try:
            mf = m_raw.astype(np.float64).ravel()
            rf = r_raw.astype(np.float64).ravel()
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError(f"frame {n} must be numeric: {exc}") from exc
        if mf.size == 0 or rf.size != mf.size or not np.all(np.isfinite(mf)) or not np.all(np.isfinite(rf)):
            raise ValueError(f"frame {n} has invalid or non-finite mic/ref samples")
        e_out = process(m, r)
        if isinstance(e_out, (str, bytes, bytearray, memoryview)):
            raise ValueError(f"echo guard returned non-numeric output at frame {n}")
        e_raw = np.asarray(e_out)
        if e_raw.dtype == np.bool_:
            raise ValueError(f"echo guard returned bool output at frame {n}")
        try:
            e = e_raw.astype(np.float64).ravel()
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError(f"echo guard returned non-numeric output at frame {n}: {exc}") from exc
        if e.size != mf.size or not np.all(np.isfinite(e)):
            raise ValueError(f"echo guard returned invalid output at frame {n}")
        if n >= 3:
            prev_r = np.asarray(frame_list[n - 3][1], dtype=np.float64).ravel()
            if prev_r.size == mf.size and _safe_norm(prev_r) > 1e3:
                st = _safe_residual_ratio(mf, prev_r)
                erle = _safe_erle_db(mf, e)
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

    frames = _load_dump(_resolve_dump_path())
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
