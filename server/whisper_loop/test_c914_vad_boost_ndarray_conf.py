"""Cycle 914: Silero voice_confidence can return a numpy array. The smooth_window log used f"{raw:.2f}", which raised
TypeError (ndarray.__format__), so pipecat dropped the frame and the smooth-start rescue never applied (c913: 15 VADProcessor
exceptions at vad_boost.py:113 across 24 runs, 6 in the lost-Turn-3 run seed 21766)."""
import numpy as np
import vad_boost
from pipecat.audio.vad.vad_analyzer import VADAnalyzer, VADParams, VADState

C875 = [0.36, 0.79, 0.64, 0.46, 0.43, 0.21, 0.73, 0.29]


class _NpSeq(VADAnalyzer):
    def __init__(self, seq):
        super().__init__(sample_rate=16000, params=VADParams(confidence=0.7, start_secs=0.2, stop_secs=0.8, min_volume=0.0))
        self._seq = list(seq)
        self.set_sample_rate(16000)

    def num_frames_required(self) -> int:
        return 512

    def voice_confidence(self, buffer):
        return np.array([self._seq.pop(0) if self._seq else 0.0], dtype=np.float32)


def test_ndarray_conf_smooth_start_rescues_c875():
    vad_boost.reset()
    vad_boost.mark_bargein()
    v = vad_boost.boosted(_NpSeq, 0.55, 1.5, start_frames=4, smooth_start=0.5)(C875)
    frame = b"\x10\x27" * 512
    states = [v._run_analyzer(frame) for _ in range(len(C875))]
    assert VADState.SPEAKING in states
    assert vad_boost.stats.get("smooth_windows", 0) >= 1
