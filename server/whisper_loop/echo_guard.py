"""Echo guard (self-speech check for barge-in). Keeps the last ref_ms of the bot's own outgoing
audio (16 kHz PCM16) and judges whether a recent mic window is explained by that playback.

For each candidate lag (0..max_lag_ms) it fits one gain g = <m, r>/<r, r> and takes the residual
energy ratio |m - g r|^2 / |m|^2. Lowest ratio over lags is reported. A low ratio means the mic
window is mostly a scaled, delayed copy of the playback (echo); a high ratio means something else
(the user) is in it. Pure numpy, no state beyond the reference ring buffer.
Limits: one tap per lag, so long room reverb is only partly explained (see vad_echo_guard probe).
"""
from __future__ import annotations
import math
import numpy as np

SR = 16000
_MAX_PROCESS_SAMPLES = SR * 60  # 60 s at 16 kHz (960,000 samples)


def _finite_float(val: object, default: float, lo: float | None = None, hi: float | None = None) -> float:
    if isinstance(val, (bool, np.bool_)) or not isinstance(val, (int, float, np.integer, np.floating)):
        f = default
    else:
        try:
            f = float(val)
        except OverflowError:
            f = default
        if not math.isfinite(f):
            f = default
    if lo is not None and f < lo:
        f = lo
    if hi is not None and f > hi:
        f = hi
    return f


def _sanitize_1d(arr: object, dtype: np.dtype | type) -> np.ndarray:
    if arr is None or isinstance(arr, (bool, np.bool_, str, bytes, bytearray, memoryview)):
        return np.zeros(0, dtype=dtype)
    try:
        raw = np.asarray(arr)
    except (TypeError, ValueError, OverflowError):
        return np.zeros(0, dtype=dtype)
    if raw.dtype == np.bool_:
        return np.zeros(0, dtype=dtype)
    try:
        x = np.asarray(raw, dtype=dtype).reshape(-1)
    except (TypeError, ValueError, OverflowError):
        return np.zeros(0, dtype=dtype)
    if x.size and not np.all(np.isfinite(x)):
        x = np.nan_to_num(x, copy=True, nan=0.0, posinf=0.0, neginf=0.0)
    return x


def _align_ref(ref: np.ndarray, n: int) -> np.ndarray:
    if len(ref) == n:
        return ref
    if len(ref) > n:
        return ref[:n]
    out = np.zeros(n, dtype=ref.dtype)
    if len(ref) > 0:
        out[:len(ref)] = ref
    return out


class EchoGuard:
    def __init__(self, ref_ms: float = 1500, max_lag_ms: float = 300, lag_step_ms: float = 1.0,
                 threshold: float = 0.5):
        safe_ref_ms = _finite_float(ref_ms, 1500.0, lo=1.0, hi=60_000.0)
        safe_max_lag_ms = _finite_float(max_lag_ms, 300.0, lo=0.0, hi=60_000.0)
        safe_lag_step_ms = _finite_float(lag_step_ms, 1.0, lo=1e-3, hi=60_000.0)
        self.ref = np.zeros(max(1, int(SR * safe_ref_ms / 1000)), dtype=np.float32)
        self.max_lag = max(0, int(SR * safe_max_lag_ms / 1000))
        self.step = max(1, int(SR * safe_lag_step_ms / 1000))
        self.threshold = _finite_float(threshold, 0.5, lo=0.0, hi=1.0)

    def reset(self) -> None:
        """Clear the playback reference ring buffer."""
        self.ref.fill(0.0)

    def push_playback(self, pcm: bytes | bytearray | memoryview | np.ndarray) -> None:
        if isinstance(pcm, (bytes, bytearray, memoryview)):
            try:
                raw_mv = memoryview(pcm)
                mv = raw_mv.cast("B") if raw_mv.c_contiguous else memoryview(raw_mv.tobytes())
            except (TypeError, ValueError):
                return
            even_len = len(mv) - (len(mv) % 2)
            if even_len == 0:
                return
            max_bytes = len(self.ref) * 2
            if even_len > max_bytes:
                mv = mv[even_len - max_bytes:even_len]
            else:
                mv = mv[:even_len]
            x = np.frombuffer(mv, dtype=np.int16).astype(np.float32)
        else:
            x = _sanitize_1d(pcm, np.float32)
            if len(x) == 0:
                return
        if len(x) >= len(self.ref):
            self.ref[:] = x[-len(self.ref):]
        else:
            self.ref = np.roll(self.ref, -len(x)); self.ref[-len(x):] = x

    def residual_ratio(self, mic: np.ndarray) -> float:
        """mic: the most recent mic samples, aligned so mic[-1] is 'now' (same clock as ref[-1])."""
        m = _sanitize_1d(mic, np.float32); n = len(m)
        if n == 0:
            return 0.0
        me = float(m @ m)
        if not math.isfinite(me) or me <= 1e-6:
            return 0.0
        best = 1.0
        for lag in range(0, self.max_lag + 1, self.step):
            end = len(self.ref) - lag
            if end - n < 0:
                break
            r = self.ref[end - n:end]; re = float(r @ r)
            if not math.isfinite(re) or re <= 1e-6:
                continue
            c = float(m @ r)
            if not math.isfinite(c):
                continue
            denom = me * re
            num = c * c
            if not (math.isfinite(denom) and denom > 0.0 and math.isfinite(num)):
                continue
            best = min(best, max(0.0, 1.0 - num / denom))
        return max(0.0, min(1.0, best))

    def is_user(self, mic: np.ndarray) -> bool:
        return self.residual_ratio(mic) > self.threshold


class NlmsEchoGuard:
    """Multi-tap variant: a time-domain NLMS adaptive filter (taps_ms of the bot's playback) predicts
    the echo in the mic stream and keeps the residual. residual_ratio() compares the last window of
    residual to the same window of mic. Feed mic and playback sample-aligned via process()."""

    def __init__(self, taps_ms: float = 400, mu: float = 0.5, window_ms: float = 200, threshold: float = 0.5,
                 floor_rms: float = 100.0, dual: bool = False, copy_ratio: float = 0.5,
                 copy_erle: float | None = None):
        safe_taps_ms = _finite_float(taps_ms, 400.0, lo=1e-3, hi=60_000.0)
        safe_win_ms = _finite_float(window_ms, 200.0, lo=1e-3, hi=60_000.0)
        self.L = max(1, int(SR * safe_taps_ms / 1000))
        # dual (two-filter double-talk guard): the background filter w always adapts; the output uses a
        # frozen foreground copy wf, refreshed only when w clearly cancels (window residual < copy_ratio
        # of mic energy and below the foreground's). Adapting on the user's own speech then cannot leak
        # into the output (cycle 069 injected the bot's reply that way).
        self.dual = bool(dual)
        self.copy_ratio = _finite_float(copy_ratio, 0.5, lo=0.0)
        # copy_erle (opt-in): also copy whenever w merely beats wf, as long as w itself cancels
        # (window residual < copy_erle of mic). The 2x rule alone left wf lagging on short, interrupted
        # replies (cycle 073 offline: median 0 dB echo reduction on live-dumped echo).
        self.copy_erle = None if copy_erle is None else _finite_float(copy_erle, 0.5, lo=0.0)
        self.wf = np.zeros(self.L, dtype=np.float64)
        self.copies = 0; self.resets = 0
        # regulariser: without it, near-silent playback plus mic noise blows the update up (measured cycle 068)
        self.floor_rms = _finite_float(floor_rms, 100.0, lo=1e-3, hi=1e6)
        self.delta = self.L * self.floor_rms ** 2
        self.w = np.zeros(self.L, dtype=np.float64)
        self.mu = _finite_float(mu, 0.5, lo=0.0, hi=1e6)
        self.threshold = _finite_float(threshold, 0.5, lo=0.0, hi=1.0)
        self.buf = np.zeros(self.L, dtype=np.float64)   # newest reference sample at index 0
        self.win = max(1, int(SR * safe_win_ms / 1000))
        self.mic_hist = np.zeros(self.win); self.res_hist = np.zeros(self.win); self.bg_hist = np.zeros(self.win)
        self.adapt = True  # caller may freeze adaptation (e.g. during detected double-talk)

    def reset(self) -> None:
        """Reset adaptive filter weights and audio histories for a new session/route."""
        self.w.fill(0.0)
        self.wf.fill(0.0)
        self.buf.fill(0.0)
        self.mic_hist.fill(0.0)
        self.res_hist.fill(0.0)
        self.bg_hist.fill(0.0)
        self.adapt = True

    def process(self, mic: np.ndarray, ref: np.ndarray) -> np.ndarray:
        mic = _sanitize_1d(mic, np.float64)
        if len(mic) > _MAX_PROCESS_SAMPLES:
            mic = mic[-_MAX_PROCESS_SAMPLES:]
        n = len(mic)
        if n == 0:
            return np.zeros(0, dtype=np.float64)
        ref_arr = _sanitize_1d(ref, np.float64)
        if len(ref_arr) > _MAX_PROCESS_SAMPLES:
            ref_arr = ref_arr[-_MAX_PROCESS_SAMPLES:]
        ref = _align_ref(ref_arr, n)
        e = np.empty_like(mic); eb = np.empty_like(mic)
        buf, w, wf, mu, dual = self.buf, self.w, self.wf, self.mu, self.dual
        for i in range(n):
            buf[1:] = buf[:-1]; buf[0] = ref[i]
            ei = mic[i] - w @ buf; eb[i] = ei
            e[i] = mic[i] - wf @ buf if dual else ei
            if self.adapt:
                denom = float(buf @ buf) + self.delta
                if math.isfinite(ei) and math.isfinite(denom) and denom > 0.0:
                    step = mu * ei / denom
                    if math.isfinite(step):
                        upd = w + step * buf
                        if np.all(np.isfinite(upd)):
                            w[:] = upd
        k = min(n, self.win)
        self.mic_hist = np.concatenate([self.mic_hist, mic[-k:]])[-self.win:]
        self.res_hist = np.concatenate([self.res_hist, e[-k:]])[-self.win:]
        self.bg_hist = np.concatenate([self.bg_hist, eb[-k:]])[-self.win:]
        if dual:
            em, ebg, efg = (float(h @ h) for h in (self.mic_hist, self.bg_hist, self.res_hist))
            if not (math.isfinite(em) and math.isfinite(ebg) and math.isfinite(efg)):
                return e
            better = ebg < self.copy_ratio * efg  # background clearly beats the output filter
            if self.copy_erle is not None:
                better = better or (ebg < efg and ebg < self.copy_erle * em)
            if em > 1e-6 and better:
                self.wf[:] = w; self.copies += 1
                self.res_hist[:] = self.bg_hist  # output now uses w: judge it by w's recent residual
            elif efg > em:  # foreground adds energy: drop it
                self.wf[:] = 0.0; self.resets += 1
                self.res_hist[:] = self.mic_hist  # output is now raw mic: stop cascading resets
        return e

    def residual_ratio(self) -> float:
        me = float(self.mic_hist @ self.mic_hist)
        if not math.isfinite(me) or me <= 1e-6:
            return 0.0
        re = float(self.res_hist @ self.res_hist)
        if not math.isfinite(re):
            return 0.0
        return max(0.0, min(1.0, re / me))

    def is_user(self) -> bool:
        return self.residual_ratio() > self.threshold


class MdfEchoGuard:
    """Partitioned-Block Frequency-Domain Adaptive Filter (MDF / PBFDAF) with dual-filter
    double-talk protection (shadow adapts, foreground outputs when shadow beats foreground) and
    optional soft Wiener spectral post-filter on residual echo bins only.

    Same process(mic, ref) / residual_ratio() / is_user() contract as NlmsEchoGuard, but
    per-bin frequency normalization converges much faster on colored speech + room reverb at a
    fraction of the CPU cost (~0.25 ms per 20 ms frame vs 4-12 ms for time-domain NLMS).
    """

    def __init__(self, taps_ms: float = 480, block_ms: float = 20.0, mu: float = 1.5,
                 window_ms: float = 200, threshold: float = 0.5, floor_rms: float = 30.0,
                 dual: bool = True, copy_ratio: float = 0.85, copy_erle: float | None = 0.5,
                 psd_beta: float = 0.65, postfilter: float = 0.0, postfilter_floor: float = 0.01,
                 fg_reset_ratio: float = 1.1, fg_reset_frames: int = 1):
        safe_taps_ms = _finite_float(taps_ms, 480.0, lo=1e-3, hi=60_000.0)
        safe_block_ms = _finite_float(block_ms, 20.0, lo=1.0, hi=1000.0)
        safe_win_ms = _finite_float(window_ms, 200.0, lo=1e-3, hi=60_000.0)
        self.B = max(1, int(round(SR * safe_block_ms / 1000.0)))
        self.N = 2 * self.B
        self.K = self.B + 1
        self.M = max(1, int(np.ceil(safe_taps_ms / safe_block_ms)))
        self.L = self.M * self.B
        self.mu = _finite_float(mu, 1.5, lo=0.0, hi=1e6)
        self.threshold = _finite_float(threshold, 0.5, lo=0.0, hi=1.0)
        self.dual = bool(dual)
        self.copy_ratio = _finite_float(copy_ratio, 0.85, lo=0.0)
        self.copy_erle = None if copy_erle is None else _finite_float(copy_erle, 0.5, lo=0.0)
        self.psd_beta = _finite_float(psd_beta, 0.65, lo=0.0, hi=1.0)
        self.postfilter = _finite_float(postfilter, 0.0, lo=0.0, hi=1e6)
        self.postfilter_floor = _finite_float(postfilter_floor, 0.01, lo=0.0, hi=1.0)
        self.floor_rms = _finite_float(floor_rms, 30.0, lo=1e-3, hi=1e6)
        self.delta = self.N * (self.floor_rms ** 2)
        self.ref_floor_e = self.B * (self.floor_rms ** 2)
        self.W = np.zeros((self.M, self.K), dtype=np.complex128)
        self.Wf = np.zeros((self.M, self.K), dtype=np.complex128)
        self.X_hist = np.zeros((self.M, self.K), dtype=np.complex128)
        self.x_prev = np.zeros(self.B, dtype=np.float64)
        self.psd = np.zeros(self.K, dtype=np.float64)
        self.e_psd = np.zeros(self.K, dtype=np.float64)
        self.y_psd = np.zeros(self.K, dtype=np.float64)
        self.e_prev = np.zeros(self.B, dtype=np.float64)
        self.fg_reset_ratio = _finite_float(fg_reset_ratio, 1.1, lo=1e-3)
        self.fg_reset_frames = max(1, int(_finite_float(fg_reset_frames, 1.0, lo=1.0, hi=10_000.0)))
        self._fg_reset_streak = 0
        self.copies = 0
        self.resets = 0
        self.win = max(1, int(SR * safe_win_ms / 1000))
        self.mic_hist = np.zeros(self.win)
        self.res_hist = np.zeros(self.win)
        self.bg_hist = np.zeros(self.win)
        self.adapt = True
        self._m_rem = np.zeros(0, dtype=np.float64)
        self._r_rem = np.zeros(0, dtype=np.float64)

    def reset(self) -> None:
        """Reset MDF foreground/background weights, PSDs, and block histories for a new session/route."""
        self.W.fill(0.0)
        self.Wf.fill(0.0)
        self.X_hist.fill(0.0)
        self.x_prev.fill(0.0)
        self.psd.fill(0.0)
        self.e_psd.fill(0.0)
        self.y_psd.fill(0.0)
        self.e_prev.fill(0.0)
        self._fg_reset_streak = 0
        self.mic_hist.fill(0.0)
        self.res_hist.fill(0.0)
        self.bg_hist.fill(0.0)
        self.adapt = True
        self._m_rem = np.zeros(0, dtype=np.float64)
        self._r_rem = np.zeros(0, dtype=np.float64)

    def _process_block(self, d: np.ndarray, x: np.ndarray, postfilter_scale: float = 1.0) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        B, N = self.B, self.N
        x_2b = np.concatenate([self.x_prev, x])
        self.x_prev = x.copy()
        X_new = np.fft.rfft(x_2b, n=N)
        self.X_hist[1:] = self.X_hist[:-1]
        self.X_hist[0] = X_new

        Y_bg = np.sum(self.W * self.X_hist, axis=0)
        y_bg = np.fft.irfft(Y_bg, n=N)[B:]
        eb = d - y_bg

        if self.dual:
            Y_fg = np.sum(self.Wf * self.X_hist, axis=0)
            y_fg = np.fft.irfft(Y_fg, n=N)[B:]
            ef = d - y_fg
        else:
            Y_fg = Y_bg
            ef = eb

        ref_block_e = float(x @ x)
        if self.adapt and math.isfinite(ref_block_e) and ref_block_e >= self.ref_floor_e:
            S_xx = np.sum(self.X_hist.real ** 2 + self.X_hist.imag ** 2, axis=0)
            if np.all(np.isfinite(S_xx)):
                new_psd = self.psd_beta * self.psd + (1.0 - self.psd_beta) * S_xx
                E = np.fft.rfft(np.concatenate([np.zeros(B), eb]), n=N)
                denom = np.maximum(new_psd, S_xx) + self.delta
                if np.all(np.isfinite(denom)) and np.all(np.isfinite(E)):
                    self.psd = new_psd
                    # Shadow filter always adapts at full speed; foreground dual-filter guard protects
                    # output during double-talk and restores shadow from foreground on divergence.
                    step = (self.mu * E) / denom
                    dW = step[None, :] * np.conj(self.X_hist)
                    if np.all(np.isfinite(dW)):
                        dw_t = np.fft.irfft(dW, n=N, axis=1)[:, :B]
                        upd = self.W + np.fft.rfft(dw_t, n=N, axis=1)
                        if np.all(np.isfinite(upd)):
                            self.W = upd

        out = ef
        if self.postfilter > 0.0:
            eff_pf = self.postfilter * postfilter_scale
            if math.isfinite(eff_pf) and eff_pf > 0.0:
                Ef = np.fft.rfft(np.concatenate([self.e_prev, ef]), n=N)
                self.e_prev = ef.copy()
                ef_pow = Ef.real ** 2 + Ef.imag ** 2
                y_pow_fg = Y_fg.real ** 2 + Y_fg.imag ** 2
                if np.all(np.isfinite(ef_pow)) and np.all(np.isfinite(y_pow_fg)):
                    gain = np.clip(1.0 - (eff_pf * y_pow_fg) / (ef_pow + 1e-9), self.postfilter_floor, 1.0)
                    cand = np.fft.irfft(Ef * gain, n=N)[B:]
                    if np.all(np.isfinite(cand)):
                        out = cand
            else:
                self.e_prev = ef.copy()

        return out, ef, eb

    def process(self, mic: np.ndarray, ref: np.ndarray, allow_fg_reset: bool = True,
                postfilter_scale: float = 1.0, allow_fg_copy: bool = True) -> np.ndarray:
        mic = _sanitize_1d(mic, np.float64)
        if len(mic) > _MAX_PROCESS_SAMPLES:
            mic = mic[-_MAX_PROCESS_SAMPLES:]
        n = len(mic)
        if n == 0:
            return np.zeros(0, dtype=np.float64)
        ref_arr = _sanitize_1d(ref, np.float64)
        if len(ref_arr) > _MAX_PROCESS_SAMPLES:
            ref_arr = ref_arr[-_MAX_PROCESS_SAMPLES:]
        ref = _align_ref(ref_arr, n)
        safe_pf_scale = _finite_float(postfilter_scale, 0.0, lo=0.0, hi=1e6)
        if n % self.B == 0 and len(self._m_rem) == 0:
            out = np.empty(n, dtype=np.float64)
            ef = np.empty(n, dtype=np.float64)
            eb = np.empty(n, dtype=np.float64)
            for i in range(0, n, self.B):
                out[i:i + self.B], ef[i:i + self.B], eb[i:i + self.B] = self._process_block(
                    mic[i:i + self.B], ref[i:i + self.B], postfilter_scale=safe_pf_scale
                )
        else:
            m_all = np.concatenate([self._m_rem, mic])
            r_all = np.concatenate([self._r_rem, ref])
            n_blocks = len(m_all) // self.B
            o_list, f_list, b_list = [], [], []
            for b in range(n_blocks):
                s = b * self.B
                ob, fb, bb = self._process_block(m_all[s:s + self.B], r_all[s:s + self.B], postfilter_scale=safe_pf_scale)
                o_list.append(ob); f_list.append(fb); b_list.append(bb)
            self._m_rem = m_all[n_blocks * self.B:]
            self._r_rem = r_all[n_blocks * self.B:]
            out = np.concatenate(o_list) if o_list else np.zeros(0, dtype=np.float64)
            ef = np.concatenate(f_list) if f_list else np.zeros(0, dtype=np.float64)
            eb = np.concatenate(b_list) if b_list else np.zeros(0, dtype=np.float64)
            if len(out) < n:
                pad = mic[len(out):]
                out = np.concatenate([out, pad])
                ef = np.concatenate([ef, pad])
                eb = np.concatenate([eb, pad])
            elif len(out) > n:
                out = out[-n:]; ef = ef[-n:]; eb = eb[-n:]

        k = min(n, self.win)
        self.mic_hist = np.concatenate([self.mic_hist, mic[-k:]])[-self.win:]
        self.res_hist = np.concatenate([self.res_hist, ef[-k:]])[-self.win:]
        self.bg_hist = np.concatenate([self.bg_hist, eb[-k:]])[-self.win:]
        if self.dual:
            em, ebg, efg = (float(h @ h) for h in (self.mic_hist, self.bg_hist, self.res_hist))
            ref_e = float(ref @ ref)
            if not (math.isfinite(em) and math.isfinite(ebg) and math.isfinite(efg)):
                return out
            floor_e = self.win * (50.0 ** 2)
            better = ebg < self.copy_ratio * efg
            if self.copy_erle is not None:
                better = better or (ebg < efg and ebg < self.copy_erle * em)
            if allow_fg_copy and em > floor_e and better:
                self.Wf[:] = self.W; self.copies += 1
                self.res_hist[:] = self.bg_hist
                self._fg_reset_streak = 0
            elif em > floor_e and ((ebg > 1.25 * efg and efg < 0.8 * em) or ebg > 2.0 * max(efg, em)):
                self.W[:] = self.Wf
                self.bg_hist[:] = self.res_hist
                self._fg_reset_streak = 0
            elif (allow_fg_reset and em > floor_e and math.isfinite(ref_e) and ref_e >= self.ref_floor_e
                  and efg > self.fg_reset_ratio * em):
                self._fg_reset_streak += 1
                if self._fg_reset_streak >= self.fg_reset_frames:
                    self.Wf[:] = 0.0; self.resets += 1
                    self.res_hist[:] = self.mic_hist  # output is now raw mic: stop cascading resets
                    self._fg_reset_streak = 0
            else:
                self._fg_reset_streak = 0
        return out

    def residual_ratio(self) -> float:
        me = float(self.mic_hist @ self.mic_hist)
        if not math.isfinite(me) or me <= 1e-6:
            return 0.0
        re = float(self.res_hist @ self.res_hist)
        if not math.isfinite(re):
            return 0.0
        return max(0.0, min(1.0, re / me))

    def is_user(self) -> bool:
        return self.residual_ratio() > self.threshold
