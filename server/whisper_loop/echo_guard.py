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
