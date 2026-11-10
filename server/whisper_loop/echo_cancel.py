"""Opt-in echo cancel on the mic (VS_ECHO_GUARD=nlms), placed ahead of the VAD.

PlaybackRef records what the speaker plays: TTS audio frames, resampled to 16 kHz, laid on a
modeled real-time playback clock (a frame plays after the previous one, never before it arrives;
an InterruptionFrame drops anything still queued). EchoCancelIn takes each 16 kHz mic frame,
reads the playback reference for the same wall-clock span, runs NlmsEchoGuard, and passes the
residual on in place of the mic audio, so the VAD (and STT) hear the user, not the bot.
No disk writes; reference kept for keep_s seconds only.
"""
from __future__ import annotations

import time

import numpy as np
from pipecat.frames.frames import Frame, InputAudioRawFrame, InterruptionFrame, TTSAudioRawFrame
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor

from echo_guard import SR, NlmsEchoGuard


class PlaybackRef:
    def __init__(self, keep_s: float = 3.0, clock=time.perf_counter):
        self.segs: list[tuple[float, np.ndarray]] = []   # (play start time, 16 kHz float samples)
        self.play_end = 0.0
        self.keep_s, self.clock = keep_s, clock

    def write(self, pcm: bytes, sample_rate: int, now: float | None = None) -> None:
        now = self.clock() if now is None else now
        x = np.frombuffer(pcm, dtype=np.int16).astype(np.float64)
        if sample_rate != SR and len(x):
            x = np.interp(np.arange(0, len(x), sample_rate / SR), np.arange(len(x)), x)
        start = max(self.play_end, now)
        self.segs.append((start, x)); self.play_end = start + len(x) / SR
        self.segs = [s for s in self.segs if s[0] + len(s[1]) / SR > now - self.keep_s]

    def cut(self, now: float | None = None) -> None:
        """Interruption: audio not yet played never reaches the speaker."""
        now = self.clock() if now is None else now
        out = []
        for st, x in self.segs:
            if st >= now:
                continue
            keep = int((now - st) * SR)
            out.append((st, x[:keep]))
        self.segs = out; self.play_end = min(self.play_end, now)

    def read(self, t_end: float, n: int) -> np.ndarray:
        """n samples of playback ending at wall time t_end (zeros where nothing played)."""
        y = np.zeros(n); t0 = t_end - n / SR
        for st, x in self.segs:
            a = int(round((st - t0) * SR)); b = a + len(x)
            lo, hi = max(a, 0), min(b, n)
            if lo < hi:
                y[lo:hi] = x[lo - a:hi - a]
        return y


class EchoCancelIn(FrameProcessor):
    def __init__(self, ref: PlaybackRef, taps_ms: float = 400, dual: bool = True,
                 res_k: float | None = None, res_gain: float = 0.1, **kwargs):
        super().__init__(**kwargs)
        self.ref = ref
        self.guard = NlmsEchoGuard(taps_ms=taps_ms, dual=dual)
        # residual echo suppression (opt-in, res_k): while the speaker plays, if what is left after the
        # filter is weaker than res_k x the echo it removed, the frame is mostly the bot: scale it by
        # res_gain. Offline on the cycle-072 dump (simulated echo): single 120 ms filter + res_k 2 gave
        # 31 dB median echo reduction vs 13 dB without (cycle 074).
        self.res_k, self.res_gain = res_k, res_gain
        self.suppressed = 0
        self.frames = 0
        self.max_ratio_during_playback = 0.0
        self.proc_ms_max = 0.0
        self.clamped = 0
        self.stamped = 0

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if (isinstance(frame, InputAudioRawFrame) and direction == FrameDirection.DOWNSTREAM
                and frame.sample_rate == SR and frame.num_channels == 1):
            t = self.ref.clock(); mic = np.frombuffer(frame.audio, dtype=np.int16)
            # align the reference to when the mic captured this audio, not when it reached us
            # (queue delay jitters; cycle 071 saw the filter churn without this)
            t_cap = (getattr(frame, "metadata", None) or {}).get("capture_end_t")
            if t_cap is not None:
                self.stamped += 1
            r = self.ref.read(t_cap if t_cap is not None else t, len(mic))
            e = self.guard.process(mic, r)
            self.proc_ms_max = max(self.proc_ms_max, (self.ref.clock() - t) * 1000.0)
            self.frames += 1
            if np.any(r):
                self.max_ratio_during_playback = max(self.max_ratio_during_playback, self.guard.residual_ratio())
            # never add energy: a filter that adapted on double-talk would otherwise inject the bot's
            # own reply into the mic (measured cycle 069: STT transcribed it as a new user turn)
            if float(e @ e) > float(mic.astype(np.float64) @ mic.astype(np.float64)):
                e = mic.astype(np.float64); self.clamped += 1
            if self.res_k is not None and float(r @ r) > 1e6:
                y = mic.astype(np.float64) - e
                if float(e @ e) < self.res_k * float(y @ y):
                    e = e * self.res_gain; self.suppressed += 1
            md = dict(getattr(frame, "metadata", None) or {})
            frame = InputAudioRawFrame(audio=np.clip(e, -32768, 32767).astype(np.int16).tobytes(),
                                       sample_rate=SR, num_channels=1)
            frame.metadata.update(md)
        await self.push_frame(frame, direction)


def playback_tap(ref: PlaybackRef, inner=None):
    """on_frame hook for AudioFrameOut: feed TTS audio to the reference, cut it on interruption."""
    def on_frame(frame):
        if isinstance(frame, TTSAudioRawFrame):
            ref.write(frame.audio, frame.sample_rate)
        elif isinstance(frame, InterruptionFrame):
            ref.cut()
        if inner is not None:
            inner(frame)
    return on_frame
