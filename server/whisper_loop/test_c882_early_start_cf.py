"""Cycle 882: counterfactual early_start credit (rescue vs latency-only) on the real pipecat VADAnalyzer."""
import vad_boost
from pipecat.audio.vad.vad_analyzer import VADAnalyzer, VADParams


class _Seq(VADAnalyzer):
    def __init__(self, seq):
        super().__init__(sample_rate=16000, params=VADParams(confidence=0.7, start_secs=0.2, stop_secs=0.8, min_volume=0.0))
        self._seq = list(seq)
        self.set_sample_rate(16000)

    def num_frames_required(self) -> int:
        return 512

    def voice_confidence(self, buffer) -> float:
        return self._seq.pop(0) if self._seq else 0.0


def _run(seq, **kw):
    vad_boost.reset()
    for k in ("early_starts", "early_start_rescues", "early_start_latency_only"):
        vad_boost.stats.pop(k, None)
    vad_boost.mark_bargein()
    v = vad_boost.boosted(_Seq, 0.55, 1.5, **kw)(seq)
    for _ in range(len(seq)):
        v._run_analyzer(b"\x10\x27" * 512)
    return vad_boost.stats


def test_sustained_speech_is_latency_only():
    s = _run([0.9] * 10, start_frames=4)
    assert s.get("early_starts") == 1 and s.get("early_start_latency_only") == 1 and not s.get("early_start_rescues")


def test_four_then_dip_is_rescue():
    s = _run([0.9, 0.9, 0.9, 0.9, 0.2, 0.9, 0.9, 0.2, 0.2], start_frames=4)
    assert s.get("early_starts") == 1 and s.get("early_start_rescues") == 1 and not s.get("early_start_latency_only")


def test_five_then_dip_is_rescue_short_by_one():
    s = _run([0.9] * 5 + [0.2] * 4, start_frames=4)
    assert s.get("early_start_rescues") == 1


def test_no_start_frames_no_credit():
    s = _run([0.9] * 10)
    assert not s.get("early_starts") and not s.get("early_start_rescues") and not s.get("early_start_latency_only")
