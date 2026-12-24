# Cycle 079: correlation gate against a reverb-aware reference, offline, SIMULATED reverberant echo + double-talk.
# Same mixes as echo_doubletalk_reverb_probe.py. The echo path h is estimated causally by a Wiener fit
# (Welch cross-spectrum / auto-spectrum, 1 s FFT) on the first TRAIN seconds of the mix only; frames are scored
# only after the training span. The gate then correlates the mic with ref*h_est instead of the raw ref.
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


def _parse_train_s(raw: str | None) -> float:
    val = float("4" if raw is None else raw)
    if not math.isfinite(val) or val <= 0.0:
        raise ValueError(f"VS_PROBE_TRAIN_S must be finite and > 0, got {raw!r}")
    return val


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


def wiener(m: np.ndarray, r: np.ndarray, end: int, nfft: int = 16384, hop: int = 4096, taps: int = 9600) -> np.ndarray:
    if nfft <= 0 or hop <= 0 or taps <= 0:
        raise ValueError(f"nfft, hop, taps must be > 0, got {nfft}, {hop}, {taps}")
    if taps > nfft:
        raise ValueError(f"taps ({taps}) must be <= nfft ({nfft})")
    m_arr = np.asarray(m, dtype=np.float64).ravel()
    r_arr = np.asarray(r, dtype=np.float64).ravel()
    if not np.all(np.isfinite(m_arr)) or not np.all(np.isfinite(r_arr)):
        raise ValueError("m and r must contain only finite samples")
    limit = min(int(end), m_arr.size, r_arr.size)
    Sxy = np.zeros(nfft // 2 + 1, dtype=np.complex128)
    Sxx = np.zeros(nfft // 2 + 1, dtype=np.float64)
    w = np.hanning(nfft)
    for s in range(0, limit - nfft + 1, hop):
        X = np.fft.rfft(w * r_arr[s : s + nfft])
        Y = np.fft.rfft(w * m_arr[s : s + nfft])
        Sxy += Y * np.conj(X)
        Sxx += np.abs(X) ** 2
    denom = Sxx + 1e-3 * float(Sxx.max()) + 1e-9
    h = np.fft.irfft(Sxy / denom, nfft)[:taps]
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
    if not math.isfinite(th):
        raise ValueError(f"th must be finite, got {th!r}")
    if start < 0 or L < 0 or H <= 0:
        raise ValueError(f"invalid gate params: start={start}, L={L}, H={H}")
    m_arr = np.asarray(m, dtype=np.float64).ravel()
    ref_arr = np.asarray(ref, dtype=np.float64).ravel()
    rr_arr = np.asarray(rr, dtype=np.float64).ravel()
    if not np.all(np.isfinite(m_arr)) or not np.all(np.isfinite(ref_arr)) or not np.all(np.isfinite(rr_arr)):
        raise ValueError("m, ref, and rr must contain only finite samples")
    N = min(m_arr.size, ref_arr.size, rr_arr.size) // B
    g = np.zeros(N, dtype=bool)
    for n in range(min(start, N), N):
        a, b = n * B, (n + 1) * B
        mf = m_arr[a:b]
        if (ref_arr[max(0, b - L - B) : b] ** 2).sum() > 1e6 and float(mf @ mf) > B * (100 ** 2) and b - H - L >= 0:
            mh = m_arr[b - H : b]
            best = (0.0, 0)
            for lag in range(0, L + 1, 16):
                x = rr_arr[b - H - lag : b - lag]
                c = abs(float(mh @ x)) / (math.sqrt(float((mh @ mh) * (x @ x))) + 1e-9)
                if c > best[0]:
                    best = (c, lag)
            rc = rr_arr[a - best[1] : b - best[1]]
            g[n] = abs(float(mf @ rc)) / (math.sqrt(float((mf @ mf) * (rc @ rc))) + 1e-9) > th
    return g


def run_probe(
    dump_path: str | Path = DEFAULT_DUMP,
    train_s: float = 4.0,
    out_path: str | Path | None = None,
) -> dict[str, Any]:
    if not math.isfinite(train_s) or train_s <= 0.0:
        raise ValueError(f"train_s must be finite and > 0, got {train_s!r}")
    mic, ref = _load_dump(dump_path)
    dly = min(DLY, ref.size)
    refd = np.concatenate([np.zeros(dly, dtype=np.float64), ref[: ref.size - dly]])
    user = mic - G * refd
    shift_frames = _compute_doubletalk_shift(user, refd, window=100)
    user_dt = np.roll(user, shift_frames * B)
    tr = int(train_s * SR)
    start = tr // B
    out: dict[str, Any] = {
        "note": (
            "SIMULATED echo and double-talk; audio from real models (cycle-072 dump); "
            "Wiener echo-path fit on first %.0f s only, scoring after it" % train_s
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
                    t0 = time.time()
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
                        "ms_per_frame": round((time.time() - t0) / max(1, n - start) * 1000.0, 2),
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
    train_s = _parse_train_s(os.environ.get("VS_PROBE_TRAIN_S", "4"))
    dump_path = os.environ.get("VS_ECHO_DUMP_PATH", DEFAULT_DUMP)
    out_path = Path("probe-results/echo_reverb_aware_gate_probe_train%gs.json" % train_s)
    run_probe(dump_path=dump_path, train_s=train_s, out_path=out_path)


if __name__ == "__main__":
    main()
