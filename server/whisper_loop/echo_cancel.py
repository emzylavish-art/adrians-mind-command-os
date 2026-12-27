"""Opt-in echo cancel on the mic (VS_ECHO_GUARD=nlms), placed ahead of the VAD.

PlaybackRef records what the speaker plays: TTS audio frames, resampled to 16 kHz, laid on a
modeled real-time playback clock (a frame plays after the previous one, never before it arrives;
an InterruptionFrame drops anything still queued). EchoCancelIn takes each 16 kHz mic frame,
reads the playback reference for the same wall-clock span, runs NlmsEchoGuard, and passes the
residual on in place of the mic audio, so the VAD (and STT) hear the user, not the bot.
No disk writes; reference kept for keep_s seconds only.
"""
from __future__ import annotations

from collections import deque
from collections.abc import Mapping
import os
import time

import numpy as np
from pipecat.frames.frames import CancelFrame, EndFrame, Frame, InputAudioRawFrame, InterruptionFrame, TTSAudioRawFrame
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor

from echo_guard import SR, MdfEchoGuard, NlmsEchoGuard


def _finite_float(val, default: float, lo: float | None = None, hi: float | None = None) -> float:
    if isinstance(val, (bool, np.bool_)) or val is None:
        out = float(default)
    else:
        try:
            out = float(val)
        except (TypeError, ValueError, OverflowError):
            out = float(default)
    if not np.isfinite(out):
        out = float(default)
    if lo is not None and out < lo:
        out = float(lo)
    if hi is not None and out > hi:
        out = float(hi)
    return out


def _opt_finite_float(val, lo: float | None = None, hi: float | None = None) -> float | None:
    if val is None or isinstance(val, (bool, np.bool_)):
        return None
    try:
        out = float(val)
    except (TypeError, ValueError, OverflowError):
        return None
    if not np.isfinite(out):
        return None
    if lo is not None and out < lo:
        out = float(lo)
    if hi is not None and out > hi:
        out = float(hi)
    return out


def _finite_int(val, default: int, lo: int | None = None, hi: int | None = None) -> int:
    if isinstance(val, (bool, np.bool_)) or val is None:
        out = int(default)
    else:
        try:
            f = float(val)
            out = int(f) if np.isfinite(f) else int(default)
        except (TypeError, ValueError, OverflowError):
            out = int(default)
    if lo is not None and out < lo:
        out = int(lo)
    if hi is not None and out > hi:
        out = int(hi)
    return out


def _finite_clock(val, clock) -> float:
    if val is not None and not isinstance(val, (bool, np.bool_)):
        try:
            f = float(val)
            if np.isfinite(f):
                return f
        except (TypeError, ValueError, OverflowError):
            pass
    if callable(clock):
        try:
            raw = clock()
            if not isinstance(raw, (bool, np.bool_)):
                f = float(raw)
                if np.isfinite(f):
                    return f
        except (TypeError, ValueError, OverflowError):
            pass
    return 0.0


_MAX_PCM_BYTES = 10 * 1024 * 1024  # 10 MB even-aligned PCM16 bound
_MAX_SEGS = 4096


def _pcm16_bytes(raw: object) -> memoryview | None:
    if not isinstance(raw, (bytes, bytearray, memoryview)):
        return None
    try:
        raw_mv = memoryview(raw)
        mv = raw_mv.cast("B") if raw_mv.c_contiguous else memoryview(raw_mv.tobytes())
    except (TypeError, ValueError):
        return None
    n_bytes = min(len(mv), _MAX_PCM_BYTES)
    n_bytes -= n_bytes % 2
    if n_bytes <= 0:
        return None
    return mv[:n_bytes]



def _lag_trace_log(msg: str) -> None:  # cycle 863
    try:
        from loguru import logger
        logger.debug(msg)
    except Exception:
        print(msg, flush=True)

class PlaybackRef:
    def __init__(self, keep_s: float = 3.0, clock=time.perf_counter):
        self.segs: list[tuple[float, np.ndarray]] = []   # (play start time, 16 kHz float samples)
        self.play_end = 0.0
        self.keep_s = _finite_float(keep_s, 3.0, lo=0.05, hi=300.0)
        self.clock = clock if callable(clock) else time.perf_counter
        self.cut_active = False

    def write(self, pcm: bytes, sample_rate: int, now: float | None = None) -> None:
        now = _finite_clock(now, self.clock)
        self.segs = [s for s in self.segs if s[0] + len(s[1]) / SR > now - self.keep_s]
        mv = _pcm16_bytes(pcm)
        if mv is None:
            return
        sr = _opt_finite_float(sample_rate)
        if sr is None or sr < 100.0 or sr > 1_000_000.0:
            return
        x = np.frombuffer(mv, dtype=np.int16).astype(np.float64)
        if sr != SR and len(x):
            x = np.interp(np.arange(0, len(x), sr / SR), np.arange(len(x)), x)
        if len(x) == 0:
            return
        start = max(self.play_end, now)
        self.segs.append((start, x)); self.play_end = start + len(x) / SR
        self.cut_active = False
        self.segs = [s for s in self.segs if s[0] + len(s[1]) / SR > now - self.keep_s]
        if len(self.segs) > _MAX_SEGS:
            del self.segs[:-_MAX_SEGS]

    def cut(self, now: float | None = None) -> None:
        """Interruption: audio not yet played never reaches the speaker."""
        now = _finite_clock(now, self.clock)
        out = []
        for st, x in self.segs:
            if st >= now:
                continue
            dt = (now - st) * SR
            if not np.isfinite(dt) or dt <= 0.0:
                continue
            keep = len(x) if dt >= len(x) else int(dt)
            if keep > 0:
                out.append((st, x[:keep]))
        self.segs = out; self.play_end = min(self.play_end, now)
        self.cut_active = True

    def reset(self) -> None:
        """Clear all buffered playback segments (e.g. on client disconnect/reconnect)."""
        self.segs.clear()
        self.play_end = 0.0
        self.cut_active = True

    def read(self, t_end: float, n: int) -> np.ndarray:
        """n samples of playback ending at wall time t_end (zeros where nothing played)."""
        n_int = _finite_int(n, 0, lo=0, hi=SR * 600)
        if n_int <= 0:
            return np.zeros(0, dtype=np.float64)
        t_end_f = _opt_finite_float(t_end)
        if t_end_f is None:
            return np.zeros(n_int, dtype=np.float64)
        y = np.zeros(n_int, dtype=np.float64); t0 = t_end_f - n_int / SR
        for st, x in self.segs:
            dt = (st - t0) * SR
            if not np.isfinite(dt):
                continue
            a = int(round(dt)); b = a + len(x)
            lo, hi = max(a, 0), min(b, n_int)
            if lo < hi:
                y[lo:hi] = x[lo - a:hi - a]
        return y


class EchoCancelIn(FrameProcessor):
    def __init__(self, ref: PlaybackRef, taps_ms: float = 400, dual: bool = True,
                 res_k: float | None = None, res_gain: float = 0.1, res_rho: float | None = None,
                 maxlag_ms: float = 200, hist_ms: float = 400,
                 level_k: float | None = None, level_tau_ms: float = 60.0, level_lag_ms: float = 60.0,
                 level_jitter_ms: float = 60.0, level_jitter_rtt_ms: float = 100.0,
                 level_cold_erle_db: float | None = None, level_cold_frames: int = 3,
                 level_cold_total_db: float | None = None, res_gain_erl_ref: float | None = None,
                 level_erl_cap: float = 0.25, level_erl_peak_ratio: float = 0.5,
                 level_max_ratio: float | None = None,
                 level_soft_knee: bool = False, level_soft_knee_floor: float = 2.0,
                 level_soft_knee_release: float = 0.0,
                 level_soft_knee_erl_ref: float | None = None,
                 level_soft_knee_max_ratio: float | None = None,
                 level_cut_release: bool = False,
                 fg_reset_dt_guard: bool = False, fg_reset_ratio: float = 1.1, fg_reset_frames: int = 1,
                 copy_ratio: float = 0.85, copy_erle: float | None = 0.5,
                 copy_dt_guard: bool = False, copy_dt_k: float | None = None,
                 backend: str = "nlms", mu: float | None = None, psd_beta: float | None = None, floor_rms: float | None = None, postfilter: float = 0.0,
                 postfilter_dt_scale: float | None = None,
                 dt_bypass_ratio: float | None = None,
                 dt_bypass_min_erl: float | None = None,
                 postfilter_erl_ref: float | None = None,
                 postfilter_erl_max_scale: float = 1.5, **kwargs):
        super().__init__(**kwargs)
        self.ref = ref
        self.backend = "mdf" if (isinstance(backend, str) and backend.strip().lower() == "mdf") else "nlms"
        self.postfilter = _finite_float(postfilter, 0.0, lo=0.0, hi=1e6)
        if self.backend == "mdf":
            self.guard = MdfEchoGuard(taps_ms=taps_ms, mu=(1.5 if mu is None else mu),
                                      psd_beta=(0.65 if psd_beta is None else psd_beta),
                                      floor_rms=(30.0 if floor_rms is None else floor_rms),
                                      dual=dual, postfilter=postfilter,
                                      copy_ratio=copy_ratio, copy_erle=copy_erle,
                                      fg_reset_ratio=fg_reset_ratio, fg_reset_frames=fg_reset_frames)
        else:
            self.guard = NlmsEchoGuard(taps_ms=taps_ms, mu=(0.5 if mu is None else mu),
                                       floor_rms=(100.0 if floor_rms is None else floor_rms), dual=dual,
                                       copy_ratio=copy_ratio, copy_erle=copy_erle)
        # residual echo suppression (opt-in, res_k): while the speaker plays, if what is left after the
        # filter is weaker than res_k x the echo it removed, the frame is mostly the bot: scale it by
        # res_gain. Offline on the cycle-072 dump (simulated echo): single 120 ms filter + res_k 2 gave
        # 31 dB median echo reduction vs 13 dB without (cycle 074).
        self.res_k = _opt_finite_float(res_k, lo=0.0)
        self.res_gain = _finite_float(res_gain, 0.1, lo=0.0, hi=1.0)
        self.suppressed = 0
        # correlation gate (opt-in, res_rho): estimate the echo delay as the best-correlated lag of the
        # last hist_ms of mic against the reference (causal), then call a frame echo-dominated when it
        # correlates with the reference at that lag above res_rho. Works on frames the filter clamps.
        # Offline on the cycle-072 dump (simulated echo, a pure scaled delay): rho 0.85 gated 98% of 53
        # echo-only frames and 0 of 6 user-dominated frames, 0.18 ms/frame (cycle 075). A real room
        # reverberates, which lowers correlation: needs a real-speaker check before default-on.
        self.res_rho = _opt_finite_float(res_rho, lo=0.0, hi=1.0)
        _maxlag_ms = _finite_float(maxlag_ms, 200.0, lo=1.0, hi=10_000.0)
        _hist_ms = _finite_float(hist_ms, 400.0, lo=20.0, hi=10_000.0)
        self.L, self.H = max(1, int(SR * _maxlag_ms / 1000)), max(1, int(SR * _hist_ms / 1000))
        self.mic_hist = np.zeros(0)
        self.corr_gated = 0; self.last_lag = None
        self.lag_trace = os.environ.get("VS_EC_LAG_TRACE", "").strip() == "1"  # cycle 863
        # level gate (opt-in, level_k): while reference envelope is active, treat a frame as echo unless
        # its energy exceeds level_k x learned ERL x reverb-shaped energy envelope of delayed reference.
        # Direct + leaky-integrator tail tracks room decay without peak-hold overhang; ERL uses a clamped
        # sliding median so brief double-talk cannot pull the threshold up (cycle 083).
        self.level_k = _opt_finite_float(level_k, lo=0.0)
        self.level_tau_ms = _finite_float(level_tau_ms, 60.0, lo=1.0)
        self.level_lag_ms = _finite_float(level_lag_ms, 60.0, lo=0.0)
        self.level_jitter_ms = _finite_float(level_jitter_ms, 60.0, lo=0.0)
        self.level_jitter_rtt_ms = _finite_float(level_jitter_rtt_ms, 100.0, lo=0.0)
        self._level_tail = 0.0
        self._level_env = 0.0
        self._level_gate_env = 0.0
        self._erl_hist: deque[float] = deque(maxlen=21)
        self._level_erl: float | None = None
        self.level_gated = 0
        # hybrid cold-start convergence gate (opt-in, level_cold_erle_db): arm the level gate only
        # while the adaptive filter is unconverged (cold start or after a foreground reset), and
        # release it once the filter achieves >= level_cold_erle_db ERLE for level_cold_frames
        # consecutive active-playback frames so converged double-talk passes untouched (cycle 085).
        self.level_cold_erle_db = _opt_finite_float(level_cold_erle_db, lo=-120.0, hi=120.0)
        self.level_cold_frames = _finite_int(level_cold_frames, 3, lo=1)
        self.level_cold_total_db = _opt_finite_float(level_cold_total_db, lo=-120.0, hi=120.0)
        self.res_gain_erl_ref = _opt_finite_float(res_gain_erl_ref, lo=1e-6)
        self.level_erl_cap = _finite_float(level_erl_cap, 0.25, lo=1e-4)
        self.level_erl_peak_ratio = _finite_float(level_erl_peak_ratio, 0.5, lo=1e-4)
        self.level_max_ratio = _opt_finite_float(level_max_ratio, lo=0.0)
        self.level_soft_knee = bool(level_soft_knee)
        self.level_soft_knee_floor = _finite_float(level_soft_knee_floor, 2.0, lo=0.0)
        self.level_soft_knee_release = _finite_float(level_soft_knee_release, 0.0, lo=0.0, hi=0.99)
        self.level_soft_knee_erl_ref = _opt_finite_float(level_soft_knee_erl_ref, lo=1e-6)
        self.level_soft_knee_max_ratio = _opt_finite_float(level_soft_knee_max_ratio, lo=0.05, hi=0.99)
        self.level_soft_frames = 0
        self.level_soft_release_frames = 0
        self.level_soft_erl_tightened = 0
        self.level_soft_lo_capped = 0
        self._soft_knee_gain = 0.0
        self._level_active = False
        self._last_eff_ratio: float | None = None
        self.level_cut_release = bool(level_cut_release)
        self.level_cut_released = 0
        self.fg_reset_dt_guard = bool(fg_reset_dt_guard)
        self.fg_reset_dt_blocked = 0
        self.copy_dt_guard = bool(copy_dt_guard)
        self.copy_dt_k = _opt_finite_float(copy_dt_k, lo=0.0)
        self.fg_copy_dt_blocked = 0
        self.postfilter_dt_scale = _opt_finite_float(postfilter_dt_scale, lo=0.0)
        self.postfilter_dt_scaled = 0
        self.dt_bypass_ratio = _opt_finite_float(dt_bypass_ratio, lo=0.0, hi=1.0)
        self.dt_bypass_min_erl = _opt_finite_float(dt_bypass_min_erl, lo=0.0)
        self.dt_bypassed = 0
        self.postfilter_erl_ref = _opt_finite_float(postfilter_erl_ref, lo=1e-6)
        self.postfilter_erl_max_scale = _finite_float(postfilter_erl_max_scale, 1.5, lo=1.0)
        self.postfilter_erl_boosted = 0
        self._unlock_ratio = (10.0 ** (-self.level_cold_erle_db / 10.0)) if self.level_cold_erle_db is not None else None
        self._unlock_total_ratio = (10.0 ** (-self.level_cold_total_db / 10.0)) if self.level_cold_total_db is not None else None
        self._aec_converged = False
        self._conv_streak = 0
        self._last_resets = 0
        self._reset_copies = 0
        self.level_unlocked_frames = 0

        self.frames = 0
        self.max_ratio_during_playback = 0.0
        self.proc_ms_max = 0.0
        self.clamped = 0
        # cumulative playback-active energy totals for ERLE reporting (cycle 790); not cleared by reset()
        self.erle_frames = 0
        self.erle_mic_e = 0.0
        self.erle_aec_e = 0.0
        self.erle_out_e = 0.0
        # optional near-end activity windows [(t_start, t_end_or_inf)] in ref.clock time (probe-fed, cycle 791):
        # playback frames outside every window (with margins) count as echo-only for ERLE.
        self.erle_near_windows: list | None = None
        self.erle_near_pre_s = 0.15
        self.erle_near_post_s = 0.40
        self.erle_eo_frames = 0
        self.erle_eo_mic_e = 0.0
        self.erle_eo_aec_e = 0.0
        self.erle_eo_out_e = 0.0
        self.stamped = 0
        self._lag_cand: int | None = None
        self._lag_cand_streak = 0
        self.lag_jumps_blocked = 0
        self._last_rho: float | None = None
        self.corr_dt_rejected = 0

    def reset(self, clear_ref: bool = True) -> None:
        """Reset adaptive filter and echo-path tracking state for a new client/audio route.

        Preserves static configuration and cumulative telemetry counters.
        """
        if hasattr(self.guard, "reset"):
            self.guard.reset()
        if clear_ref:
            self.ref.reset()
        self.mic_hist = np.zeros(0)
        self.last_lag = None
        self._lag_cand = None
        self._lag_cand_streak = 0
        self._last_rho = None
        self._level_tail = 0.0
        self._level_env = 0.0
        self._level_gate_env = 0.0
        self._erl_hist.clear()
        self._level_erl = None
        self._soft_knee_gain = 0.0
        self._level_active = False
        self._last_eff_ratio = None
        self._aec_converged = False
        self._conv_streak = 0
        self._last_resets = getattr(self.guard, "resets", 0)
        self._reset_copies = getattr(self.guard, "copies", 0)

    def _echo_dominated(self, mic: np.ndarray, t_end: float, dt_active: bool = False) -> bool:
        self._last_rho = None
        n = len(mic); L, H = self.L, self.H
        if n <= 0 or H < n:
            return False
        self.mic_hist = np.concatenate([self.mic_hist, mic])[-H:]
        if float(mic @ mic) <= n * 100.0 ** 2 or len(self.mic_hist) < H:
            return False
        r = self.ref.read(t_end, H + L)  # r[-H:] is aligned with mic_hist at lag 0
        if float(r[-(n + L):] @ r[-(n + L):]) <= 1e6:
            return False
        mh = self.mic_hist; me = float(mh @ mh); best, lag = 0.0, 0
        for k in range(0, L + 1, 16):
            rr = r[L - k:L - k + H]; den = np.sqrt(me * float(rr @ rr)) + 1e-9
            c = abs(float(mh @ rr)) / den
            if c > best:
                best, lag = c, k
        _prev_lag_c863 = self.last_lag
        use_lag = lag
        if best >= 0.25:
            if self.last_lag is None:
                if (lag * 1000.0 / SR) > self.level_lag_ms + 40.0:
                    self._erl_hist.clear()
                    self._level_erl = None
                    self._level_tail = 0.0
                    self._level_env = 0.0
                    self._level_gate_env = 0.0
                self.last_lag = lag
                self._lag_cand = None
                self._lag_cand_streak = 0
            else:
                max_step = int(round(0.040 * SR))  # +/-40 ms normal jitter tracking
                if abs(lag - self.last_lag) <= max_step:
                    if not dt_active:
                        self.last_lag = lag
                    self._lag_cand = None
                    self._lag_cand_streak = 0
                elif self._level_erl is None:
                    # Cold-start recovery: before ERL is established, do not pin onto a bogus initial lag
                    self.last_lag = lag
                    self._lag_cand = None
                    self._lag_cand_streak = 0
                elif (not dt_active or self._lag_jump_echo_consistent(mic, t_end, lag, best=best)) and best >= 0.30:
                    if self._lag_cand is not None and abs(lag - self._lag_cand) <= int(round(0.030 * SR)):
                        self._lag_cand_streak += 1
                    else:
                        self._lag_cand = lag
                        self._lag_cand_streak = 1
                    if self._lag_cand_streak >= 2:
                        self.last_lag = lag
                        self._lag_cand = None
                        self._lag_cand_streak = 0
                        # Reset lag-dependent reference envelopes at the new lag.
                        self._level_tail = 0.0
                        self._level_env = 0.0
                        self._level_gate_env = 0.0
                        # Only reset learned ERL when it is inconsistent/poisoned low at the new
                        # lag; preserve healthy room ERL across Wi-Fi<->3G handoffs and >40 ms 3G
                        # jitter excursions so lag jumps do not drop level-gate protection or
                        # re-seed _level_erl from a single noisy/quiet frame.
                        if self._level_erl is not None:
                            rr_new = self.ref.read(t_end - lag / SR, len(mic))
                            r_e_new = float(rr_new @ rr_new)
                            if r_e_new > 1e6 and float(mic @ mic) > 1.8 * self._level_erl * r_e_new:
                                self._erl_hist.clear()
                                self._level_erl = None
                    else:
                        use_lag = self.last_lag
                        self.lag_jumps_blocked += 1
                else:
                    self._lag_cand = None
                    self._lag_cand_streak = 0
                    use_lag = self.last_lag
                    self.lag_jumps_blocked += 1
        elif self.last_lag is not None:
            self._lag_cand = None
            self._lag_cand_streak = 0
            use_lag = self.last_lag
        if self.lag_trace and (self.last_lag != _prev_lag_c863 or (best >= 0.25 and use_lag != lag)):
            # cycle 863: opt-in (VS_EC_LAG_TRACE=1) log of every committed lag change and every held/blocked estimate
            _f = "na" if _prev_lag_c863 is None else f"{_prev_lag_c863 * 1000.0 / SR:.0f}"
            _t = "na" if self.last_lag is None else f"{self.last_lag * 1000.0 / SR:.0f}"
            _lag_trace_log(f"VS-ECHOLAG {'move' if self.last_lag != _prev_lag_c863 else 'hold'} from_ms={_f} to_ms={_t} est_ms={lag * 1000.0 / SR:.0f} best={best:.2f} erl={'none' if self._level_erl is None else 'set'} dt={int(bool(dt_active))} blocked={self.lag_jumps_blocked}")
        rc = r[L - use_lag + H - n:L - use_lag + H]
        m_e = float(mic @ mic)
        rc_e = float(rc @ rc)
        rho = abs(float(mic @ rc)) / (np.sqrt(m_e * rc_e) + 1e-9)
        self._last_rho = rho
        if rho <= self.res_rho:
            return False
        # Reject single-frame spurious correlation hits when mic energy vastly exceeds
        # physical echo (e.g. loud near-end vowel coincidentally correlating with playback),
        # so loud double-talk speech is not zeroed and vs_dt_rms / dt_fast stays intact.
        ref_e = max(rc_e, self._level_gate_env, self._level_env)
        if self._level_erl is not None and self.level_k is not None and ref_e > 1e6:
            eff_ratio = (
                min(self.level_k * self._level_erl, self.level_max_ratio)
                if self.level_max_ratio is not None
                else self.level_k * self._level_erl
            )
            if m_e > max(eff_ratio, self.level_erl_cap) * ref_e:
                self.corr_dt_rejected += 1
                return False
        return True

    def _lag_jump_echo_consistent(self, mic: np.ndarray, t_end: float, lag: int, best: float = 0.0) -> bool:
        """Mid-call RTT step: the double-talk flag is judged against the OLD lag's reference
        envelope, which can be stale/silent after the echo path delay jumps, so genuine echo
        arriving at the new lag looks like double-talk and re-locking is blocked. Treat the
        jump as echo (not double-talk) when the mic energy is consistent with the learned ERL
        times the reference energy at the candidate lag, or when strong 400 ms correlation
        (best >= 0.45) and physical ERL cap (m_e <= level_erl_cap * r_e) prove a poisoned low
        _level_erl was deadlocking re-lock; near-end double-talk adds energy and breaks correlation."""
        if self._level_erl is None or self._level_erl <= 0.0:
            return False
        rr = self.ref.read(t_end - lag / SR, len(mic))
        r_e = float(rr @ rr)
        if r_e <= 1e6:
            return False
        m_e = float(mic @ mic)
        if m_e <= 1.8 * self._level_erl * r_e:
            return True
        return best >= 0.45 and m_e <= self.level_erl_cap * r_e

    def _level_echo_dominated(self, mic: np.ndarray, t_end: float) -> bool:
        n = len(mic)
        if n <= 0:
            return False
        lag_ms = (self.last_lag * 1000.0 / SR) if self.last_lag is not None else self.level_lag_ms
        lag_s = lag_ms / 1000.0
        r_del = self.ref.read(t_end - lag_s, n)
        r_e = float(r_del @ r_del)
        dec = float(np.exp(-(n / SR * 1000.0) / self.level_tau_ms))
        self._level_tail = self._level_tail * dec + (1.0 - dec) * r_e
        self._level_env = 0.5 * r_e + 0.5 * self._level_tail
        gate_env = self._level_env
        jitter_active = (
            self.last_lag is not None
            and self.level_jitter_ms > 0.0
            and lag_ms > self.level_jitter_rtt_ms
        )
        if jitter_active:
            j_ms = min(self.level_jitter_ms, lag_ms - self.level_jitter_rtt_ms)
            j_n = int(round(j_ms * SR / 1000.0))
            if j_n > 0:
                span = self.ref.read(t_end - max(0.0, lag_s - j_n / SR), n + 2 * j_n)
                if len(span) >= n:
                    cs = np.empty(len(span) + 1, dtype=np.float64)
                    cs[0] = 0.0
                    np.cumsum(span * span, out=cs[1:])
                    r_e_jit = float(np.max(cs[n:] - cs[:-n]))
                    gate_env = max(gate_env, 0.5 * r_e_jit + 0.5 * self._level_tail)
        self._level_gate_env = gate_env
        m_e = float(mic @ mic)
        active = gate_env > (1e6 / 320.0 * 10.0) * (n / 320.0)
        self._level_active = active
        eff_ratio = (
            min(self.level_k * self._level_erl, self.level_max_ratio)
            if (self._level_erl is not None and self.level_max_ratio is not None)
            else (self.level_k * self._level_erl if self._level_erl is not None else 0.0)
        )
        self._last_eff_ratio = eff_ratio if self._level_erl is not None else None
        gated = bool(
            active
            and self._level_erl is not None
            and m_e > n * 100.0 ** 2
            and m_e < eff_ratio * gate_env
        )
        # Skip trailing-edge decay frames (r_e < 0.5 * _level_tail) where stale reverb tail
        # inflates _level_env relative to r_e and biases m_e / _level_env downward.
        if m_e > n * 100.0 ** 2 and r_e > 1e6 and self._level_env > 1e6 and r_e >= 0.5 * self._level_tail:
            # Use frame-level correlation at the tracked lag (from _echo_dominated when run,
            # or directly against r_del if _level_echo_dominated is called standalone/cold).
            frame_rho = (
                self._last_rho
                if self._last_rho is not None
                else abs(float(mic @ r_del)) / (np.sqrt(m_e * r_e) + 1e-9)
            )
            # In high-RTT cellular jitter (>level_jitter_rtt_ms), only learn ERL from frames
            # aligned with the tracked lag so jitter-shifted valleys cannot ratchet ERL down.
            aligned_ok = True
            if jitter_active and self.res_rho is not None:
                min_rho = 0.30 if self._level_erl is None else 0.35
                aligned_ok = frame_rho >= min_rho
            # Strongly correlated echo within physical ERL cap breaks any poisoned-low ERL
            # deadlock where dt_guard would otherwise reject genuine echo above 2x _level_erl.
            strong_echo = (
                self.res_rho is not None
                and frame_rho >= 0.45
                and m_e <= self.level_erl_cap * self._level_env
            )
            # Double-talk only adds energy to mic; never let speech exceeding 2x learned ERL poison _erl_hist.
            dt_guard = (
                self._level_erl is not None
                and not strong_echo
                and m_e >= min(self.level_k, 2.0) * self._level_erl * self._level_env
            )
            if aligned_ok and not dt_guard:
                r_win = self.ref.read(t_end, int(round(lag_s * SR)) + 3200 + n)
                if float(np.abs(mic).max()) < self.level_erl_peak_ratio * float(np.abs(r_win).max()):
                    raw_ratio = m_e / self._level_env
                    # Ignore <-23 dB frames (pre-arrival mic noise, 3G UL drop/jitter dips, or
                    # wrong-lag mismatches) when correlation lag tracking is enabled so they cannot
                    # poison _level_erl down to ~0.0003-0.007 and trigger false double-talk on echo.
                    if self.res_rho is None or raw_ratio >= 0.005:
                        ratio = min(max(raw_ratio, 1e-4), self.level_erl_cap)
                        self._erl_hist.append(ratio)
                        self._level_erl = float(np.median(self._erl_hist))
        return gated

    def _erle_echo_only(self, t: float) -> bool:
        w = self.erle_near_windows
        if w is None:
            return False
        for a, b in list(w):
            if a - self.erle_near_pre_s <= t <= b + self.erle_near_post_s:
                return False
        return True

    def erle_stats(self) -> dict:
        """Playback-active ERLE totals: aec = MDF filter only, total = after gating/suppression."""
        def _db(num: float, den: float):
            if num <= 0.0:
                return None
            return round(10.0 * float(np.log10(num / max(den, 1e-9))), 2)
        return {
            "playback_frames": int(self.erle_frames),
            "erle_aec_db": _db(self.erle_mic_e, self.erle_aec_e),
            "erle_total_db": _db(self.erle_mic_e, self.erle_out_e),
            "clamped": int(self.clamped),
            "stamped": int(getattr(self, "stamped", 0)),
            "frames": int(getattr(self, "frames", 0)),
            "echo_only": None if self.erle_near_windows is None else {
                "frames": int(self.erle_eo_frames),
                "erle_aec_db": _db(self.erle_eo_mic_e, self.erle_eo_aec_e),
                "erle_total_db": _db(self.erle_eo_mic_e, self.erle_eo_out_e),
                "near_windows": len(self.erle_near_windows),
            },
        }

    async def cleanup(self):
        self.reset(clear_ref=True)
        await super().cleanup()

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        meta = getattr(frame, "metadata", None)
        if isinstance(frame, (CancelFrame, EndFrame)) or (
            isinstance(frame, InterruptionFrame)
            and isinstance(meta, Mapping)
            and meta.get("source") in ("disconnect", "mode_switch")
        ):
            self.reset(clear_ref=True)
            await self.push_frame(frame, direction)
            return
        if (isinstance(frame, InputAudioRawFrame) and direction == FrameDirection.DOWNSTREAM
                and frame.sample_rate == SR and frame.num_channels == 1):
            mv = _pcm16_bytes(frame.audio)
            if mv is None:
                await self.push_frame(frame, direction)
                return
            t = _finite_clock(None, self.ref.clock)
            mic = np.frombuffer(mv, dtype=np.int16)
            # align the reference to when the mic captured this audio, not when it reached us
            # (queue delay jitters; cycle 071 saw the filter churn without this)
            raw_md = getattr(frame, "metadata", None)
            frame_meta = raw_md if isinstance(raw_md, Mapping) else {}
            raw_t_cap = frame_meta.get("capture_end_t")
            t_cap = _opt_finite_float(raw_t_cap)
            if t_cap is not None:
                self.stamped += 1
            r = self.ref.read(t_cap if t_cap is not None else t, len(mic))
            dt_active = False
            _mic_e: float | None = None
            _dt_env = self._level_gate_env if self._level_gate_env > 0.0 else self._level_env
            if (self.fg_reset_dt_guard or self.copy_dt_guard or self.postfilter_dt_scale is not None or self.dt_bypass_ratio is not None) and self._level_erl is not None and _dt_env > 1e6:
                _mic_f = mic.astype(np.float64)
                _mic_e = float(_mic_f @ _mic_f)
                if _mic_e >= min(self.level_k or 2.0, 2.0) * self._level_erl * _dt_env:
                    dt_active = True
            allow_fg_reset = True
            if self.fg_reset_dt_guard and dt_active:
                allow_fg_reset = False
                self.fg_reset_dt_blocked += 1
            allow_fg_copy = True
            if self.copy_dt_guard and _mic_e is not None:
                _copy_dt_k = self.copy_dt_k if self.copy_dt_k is not None else min(self.level_k or 2.0, 2.0)
                if _mic_e >= _copy_dt_k * self._level_erl * _dt_env:
                    allow_fg_copy = False
                    self.fg_copy_dt_blocked += 1
            pf_scale = 1.0
            if (self.postfilter_erl_ref is not None and self._level_erl is not None
                    and self._level_erl > self.postfilter_erl_ref):
                pf_scale = min(
                    self.postfilter_erl_max_scale,
                    float(np.sqrt(self._level_erl / max(self.postfilter_erl_ref, 1e-6))),
                )
                self.postfilter_erl_boosted += 1
            if self.postfilter_dt_scale is not None and dt_active:
                pf_scale = max(0.0, float(self.postfilter_dt_scale))
                self.postfilter_dt_scaled += 1
            if isinstance(self.guard, MdfEchoGuard) and (not allow_fg_reset or not allow_fg_copy or pf_scale != 1.0):
                e = self.guard.process(mic, r, allow_fg_reset=allow_fg_reset, postfilter_scale=pf_scale, allow_fg_copy=allow_fg_copy)
            else:
                e = self.guard.process(mic, r)
            dt_ms = (_finite_clock(None, self.ref.clock) - t) * 1000.0
            if np.isfinite(dt_ms) and dt_ms > self.proc_ms_max:
                self.proc_ms_max = dt_ms
            self.frames += 1
            if np.any(r):
                self.max_ratio_during_playback = max(self.max_ratio_during_playback, self.guard.residual_ratio())
            if self._unlock_ratio is not None:
                if self.guard.resets > self._last_resets:
                    self._last_resets = self.guard.resets
                    self._reset_copies = self.guard.copies
                    self._aec_converged = False
                    self._conv_streak = 0
                elif not self._aec_converged and float(r @ r) > 1e6:
                    _rr = self.guard.residual_ratio()
                    _total_ok = True
                    if self._unlock_total_ratio is not None:
                        _total_ok = self._level_erl is not None and (_rr * self._level_erl <= self._unlock_total_ratio)
                    if self.guard.copies > self._reset_copies and _rr <= self._unlock_ratio and _total_ok:
                        self._conv_streak += 1
                        if self._conv_streak >= self.level_cold_frames:
                            self._aec_converged = True
                    else:
                        self._conv_streak = 0
            # never add energy: a filter that adapted on double-talk would otherwise inject the bot's
            # own reply into the mic (measured cycle 069: STT transcribed it as a new user turn)
            mic_f = mic.astype(np.float64)
            _e_e = float(e @ e); _m_e = float(mic_f @ mic_f)
            if _e_e > _m_e:
                e = mic_f; self.clamped += 1
            _erle_on = float(r @ r) > 1e6
            if _erle_on:
                self.erle_frames += 1
                self.erle_mic_e += _m_e
                self.erle_aec_e += min(_e_e, _m_e)
                _erle_eo = self._erle_echo_only(t)
                if _erle_eo:
                    self.erle_eo_frames += 1
                    self.erle_eo_mic_e += _m_e
                    self.erle_eo_aec_e += min(_e_e, _m_e)
            t_ref = t_cap if t_cap is not None else t
            _lag_dt = dt_active or (
                self._level_erl is not None and _dt_env > 1e6
                and _m_e >= min(self.level_k or 2.0, 2.0) * self._level_erl * _dt_env
            )
            corr_hit = self.res_rho is not None and self._echo_dominated(mic_f, t_ref, dt_active=_lag_dt)
            raw_level_hit = self.level_k is not None and self._level_echo_dominated(mic_f, t_ref)
            if (self.dt_bypass_ratio is not None and dt_active and not self._aec_converged
                    and not raw_level_hit and not corr_hit
                    and (self.dt_bypass_min_erl is None
                         or (self._level_erl is not None and self._level_erl >= self.dt_bypass_min_erl))
                    and _m_e > 0.0 and _e_e <= _m_e and _e_e >= self.dt_bypass_ratio * _m_e):
                e = mic_f; self.dt_bypassed += 1
            if raw_level_hit and self.level_cut_release and self.ref.cut_active:
                self.level_cut_released += 1
                level_hit = False
            elif raw_level_hit and self._unlock_ratio is not None and self._aec_converged:
                self.level_unlocked_frames += 1
                level_hit = False
            else:
                level_hit = raw_level_hit
            if corr_hit:
                self.corr_gated += 1
            if level_hit:
                self.level_gated += 1
            _soft_knee_raw_gain = 0.0
            if corr_hit or level_hit:
                _gain = self.res_gain
                if level_hit and self.res_gain_erl_ref is not None and self._level_erl is not None:
                    _gain = min(_gain, _gain * (self.res_gain_erl_ref / max(self._level_erl, 1e-6)))
                if corr_hit:
                    self._soft_knee_gain = 0.0
                elif (level_hit and self.level_soft_knee
                        and self._level_erl is not None and self._last_eff_ratio is not None):
                    _floor = self.level_soft_knee_floor
                    if self.level_soft_knee_erl_ref is not None and self._level_erl > self.level_soft_knee_erl_ref:
                        _floor = _floor * float(np.sqrt(self._level_erl / max(self.level_soft_knee_erl_ref, 1e-6)))
                        self.level_soft_erl_tightened += 1
                    _gate_env = self._level_gate_env if self._level_gate_env > 0.0 else self._level_env
                    _lo = _floor * self._level_erl * _gate_env
                    _hi = self._last_eff_ratio * _gate_env
                    if self.level_soft_knee_max_ratio is not None and _lo > self.level_soft_knee_max_ratio * _hi:
                        _lo = self.level_soft_knee_max_ratio * _hi
                        self.level_soft_lo_capped += 1
                    _me = float(mic_f @ mic_f)
                    _raw_gain = _gain
                    if _hi > _lo and _me > _lo:
                        _alpha = min(1.0, (_me - _lo) / (_hi - _lo))
                        _raw_gain = _gain + (1.0 - _gain) * (_alpha * _alpha)
                        _soft_knee_raw_gain = _raw_gain
                    if self.level_soft_knee_release > 0.0:
                        _held = self._soft_knee_gain * self.level_soft_knee_release
                        if _raw_gain > _gain:
                            self._soft_knee_gain = max(_raw_gain, _held)
                            _gain = self._soft_knee_gain
                            self.level_soft_frames += 1
                        elif _held > _gain:
                            self._soft_knee_gain = _held
                            _gain = _held
                            self.level_soft_frames += 1
                            self.level_soft_release_frames += 1
                        else:
                            self._soft_knee_gain = 0.0
                    elif _raw_gain > _gain:
                        _gain = _raw_gain
                        self.level_soft_frames += 1
                e = e * _gain
            else:
                _gate_env = self._level_gate_env if self._level_gate_env > 0.0 else self._level_env
                if (self.level_soft_knee and self.level_soft_knee_release > 0.0
                        and self._level_active and not raw_level_hit
                        and self._level_erl is not None and self._last_eff_ratio is not None
                        and float(mic_f @ mic_f) >= self._last_eff_ratio * _gate_env):
                    self._soft_knee_gain = 1.0
                else:
                    self._soft_knee_gain = 0.0
                if self.res_k is not None and float(r @ r) > 1e6:
                    y = mic_f - e
                    if float(e @ e) < self.res_k * float(y @ y):
                        e = e * self.res_gain; self.suppressed += 1
            md = dict(frame_meta)
            _dt_gate_env = self._level_gate_env if self._level_gate_env > 0.0 else self._level_env
            if (not corr_hit
                    and self._level_erl is not None
                    and (self.res_rho is None or self.last_lag is not None or len(self.mic_hist) < self.H)):
                if not level_hit:
                    _dt_eff_ratio = max(self.level_k or 4.0, 4.0) * self._level_erl
                    if self.level_max_ratio is not None:
                        _dt_eff_ratio = min(_dt_eff_ratio, self.level_max_ratio)
                    # Also stamp during brief TTS inter-word pauses (_dt_gate_env <= 1e6) once lag and
                    # ERL are locked so strong unattenuated near-end onset frames aren't dropped by dt_fast.
                    if _m_e >= _dt_eff_ratio * max(_dt_gate_env, 1e6):
                        _dt_e = e if np.all(np.isfinite(e)) else np.nan_to_num(e, nan=0.0, posinf=32767.0, neginf=-32768.0)
                        _dt_rms = float(np.sqrt(float(_dt_e @ _dt_e) / max(len(_dt_e), 1)))
                        if np.isfinite(_dt_rms):
                            md["vs_dt_rms"] = _dt_rms
                elif _dt_gate_env > 1e6 and self.level_soft_knee and _soft_knee_raw_gain >= 0.25:
                    # Upper half of soft-knee (instantaneous _alpha >= 0.5, not release decay):
                    # stamp the already soft-knee-attenuated residual RMS so strong barge-in
                    # onset frames right below level_k * erl * gate_env still count toward dt_fast.
                    _dt_e = e if np.all(np.isfinite(e)) else np.nan_to_num(e, nan=0.0, posinf=32767.0, neginf=-32768.0)
                    _dt_rms = float(np.sqrt(float(_dt_e @ _dt_e) / max(len(_dt_e), 1)))
                    if np.isfinite(_dt_rms):
                        md["vs_dt_rms"] = _dt_rms
            if "vs_dt_rms" not in md:  # cycle 861: why no dt stamp this frame (trace-only diagnostic)
                if corr_hit:
                    md["vs_dt_why"] = "corr"
                elif self._level_erl is None:
                    md["vs_dt_why"] = "noerl"
                elif not (self.res_rho is None or self.last_lag is not None or len(self.mic_hist) < self.H):
                    md["vs_dt_why"] = "nolag"
                elif level_hit:
                    md["vs_dt_why"] = "lvl"
                else:
                    md["vs_dt_why"] = "low"
            if not np.all(np.isfinite(e)):
                e = np.nan_to_num(e, nan=0.0, posinf=32767.0, neginf=-32768.0)
            # cycle 866: residual/mic energy ratio in dB per frame (diagnostic for echo vs near-end VAD emits)
            _rm = float(mic_f @ mic_f)
            if np.isfinite(_rm) and _rm > 1e4:
                _re = float(np.asarray(e, dtype=np.float64) @ np.asarray(e, dtype=np.float64))
                md["vs_res_db"] = float(10.0 * np.log10((_re + 1.0) / (_rm + 1.0)))
            if _erle_on:
                _ef = np.asarray(e, dtype=np.float64)
                self.erle_out_e += float(_ef @ _ef)
                if _erle_eo:
                    self.erle_eo_out_e += float(_ef @ _ef)
            frame = InputAudioRawFrame(audio=np.clip(e, -32768, 32767).astype(np.int16).tobytes(),
                                       sample_rate=SR, num_channels=1)
            frame.metadata.update(md)
        await self.push_frame(frame, direction)


def playback_tap(ref: PlaybackRef, inner=None):
    """on_frame hook for AudioFrameOut: feed TTS audio to the reference, cut it on interruption."""
    def on_frame(frame):
        if isinstance(frame, TTSAudioRawFrame):
            ref.write(frame.audio, frame.sample_rate)
        elif isinstance(frame, (CancelFrame, EndFrame)):
            ref.reset()
        elif isinstance(frame, InterruptionFrame):
            meta = getattr(frame, "metadata", None)
            if isinstance(meta, Mapping) and meta.get("source") in ("disconnect", "mode_switch"):
                ref.reset()
            else:
                ref.cut()
        if callable(inner):
            try:
                inner(frame)
            except Exception:
                pass
    return on_frame
