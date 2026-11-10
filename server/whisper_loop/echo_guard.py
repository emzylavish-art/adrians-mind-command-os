"""Echo guard (self-speech check for barge-in). Keeps the last ref_ms of the bot's own outgoing
audio (16 kHz PCM16) and judges whether a recent mic window is explained by that playback.

For each candidate lag (0..max_lag_ms) it fits one gain g = <m, r>/<r, r> and takes the residual
energy ratio |m - g r|^2 / |m|^2. Lowest ratio over lags is reported. A low ratio means the mic
window is mostly a scaled, delayed copy of the playback (echo); a high ratio means something else
(the user) is in it. Pure numpy, no state beyond the reference ring buffer.
Limits: one tap per lag, so long room reverb is only partly explained (see vad_echo_guard probe).
"""
from __future__ import annotations
import numpy as np

SR = 16000


class EchoGuard:
    def __init__(self, ref_ms: float = 1500, max_lag_ms: float = 300, lag_step_ms: float = 1.0,
                 threshold: float = 0.5):
        self.ref = np.zeros(int(SR * ref_ms / 1000), dtype=np.float32)
        self.max_lag = int(SR * max_lag_ms / 1000)
        self.step = max(1, int(SR * lag_step_ms / 1000))
        self.threshold = threshold

    def push_playback(self, pcm: bytes | np.ndarray) -> None:
        x = np.frombuffer(pcm, dtype=np.int16) if isinstance(pcm, (bytes, bytearray)) else pcm
        x = x.astype(np.float32)
        if len(x) >= len(self.ref):
            self.ref[:] = x[-len(self.ref):]
        else:
            self.ref = np.roll(self.ref, -len(x)); self.ref[-len(x):] = x

    def residual_ratio(self, mic: np.ndarray) -> float:
        """mic: the most recent mic samples, aligned so mic[-1] is 'now' (same clock as ref[-1])."""
        m = mic.astype(np.float32); n = len(m); me = float(m @ m)
        if me <= 1e-6:
            return 0.0
        best = 1.0
        for lag in range(0, self.max_lag + 1, self.step):
            end = len(self.ref) - lag
            if end - n < 0:
                break
            r = self.ref[end - n:end]; re = float(r @ r)
            if re <= 1e-6:
                continue
            c = float(m @ r)
            best = min(best, 1.0 - (c * c) / (me * re))
        return best

    def is_user(self, mic: np.ndarray) -> bool:
        return self.residual_ratio(mic) > self.threshold


class NlmsEchoGuard:
    """Multi-tap variant: a time-domain NLMS adaptive filter (taps_ms of the bot's playback) predicts
    the echo in the mic stream and keeps the residual. residual_ratio() compares the last window of
    residual to the same window of mic. Feed mic and playback sample-aligned via process()."""

    def __init__(self, taps_ms: float = 400, mu: float = 0.5, window_ms: float = 200, threshold: float = 0.5,
                 floor_rms: float = 100.0, dual: bool = False, copy_ratio: float = 0.5,
                 copy_erle: float | None = None):
        self.L = int(SR * taps_ms / 1000)
        # dual (two-filter double-talk guard): the background filter w always adapts; the output uses a
        # frozen foreground copy wf, refreshed only when w clearly cancels (window residual < copy_ratio
        # of mic energy and below the foreground's). Adapting on the user's own speech then cannot leak
        # into the output (cycle 069 injected the bot's reply that way).
        self.dual, self.copy_ratio = dual, copy_ratio
        # copy_erle (opt-in): also copy whenever w merely beats wf, as long as w itself cancels
        # (window residual < copy_erle of mic). The 2x rule alone left wf lagging on short, interrupted
        # replies (cycle 073 offline: median 0 dB echo reduction on live-dumped echo).
        self.copy_erle = copy_erle
        self.wf = np.zeros(self.L, dtype=np.float64)
        self.copies = 0; self.resets = 0
        # regulariser: without it, near-silent playback plus mic noise blows the update up (measured cycle 068)
        self.delta = self.L * floor_rms ** 2
        self.w = np.zeros(self.L, dtype=np.float64)
        self.mu, self.threshold = mu, threshold
        self.buf = np.zeros(self.L, dtype=np.float64)   # newest reference sample at index 0
        self.win = int(SR * window_ms / 1000)
        self.mic_hist = np.zeros(self.win); self.res_hist = np.zeros(self.win); self.bg_hist = np.zeros(self.win)
        self.adapt = True  # caller may freeze adaptation (e.g. during detected double-talk)

    def process(self, mic: np.ndarray, ref: np.ndarray) -> np.ndarray:
        mic = mic.astype(np.float64); ref = ref.astype(np.float64)
        e = np.empty_like(mic); eb = np.empty_like(mic)
        buf, w, wf, mu, dual = self.buf, self.w, self.wf, self.mu, self.dual
        for i in range(len(mic)):
            buf[1:] = buf[:-1]; buf[0] = ref[i]
            ei = mic[i] - w @ buf; eb[i] = ei
            e[i] = mic[i] - wf @ buf if dual else ei
            if self.adapt:
                w += (mu * ei / (buf @ buf + self.delta)) * buf
        k = min(len(mic), self.win)
        self.mic_hist = np.concatenate([self.mic_hist, mic[-k:]])[-self.win:]
        self.res_hist = np.concatenate([self.res_hist, e[-k:]])[-self.win:]
        self.bg_hist = np.concatenate([self.bg_hist, eb[-k:]])[-self.win:]
        if dual:
            em, ebg, efg = (float(h @ h) for h in (self.mic_hist, self.bg_hist, self.res_hist))
            better = ebg < self.copy_ratio * efg  # background clearly beats the output filter
            if self.copy_erle is not None:
                better = better or (ebg < efg and ebg < self.copy_erle * em)
            if em > 1e-6 and better:
                self.wf[:] = w; self.copies += 1
                self.res_hist[:] = self.bg_hist  # output now uses w: judge it by w's recent residual
            elif efg > em:  # foreground adds energy: drop it
                self.wf[:] = 0.0; self.resets += 1
        return e

    def residual_ratio(self) -> float:
        me = float(self.mic_hist @ self.mic_hist)
        return 0.0 if me <= 1e-6 else min(1.0, float(self.res_hist @ self.res_hist) / me)

    def is_user(self) -> bool:
        return self.residual_ratio() > self.threshold
