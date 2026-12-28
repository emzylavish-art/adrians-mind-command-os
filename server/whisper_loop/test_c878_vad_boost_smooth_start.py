"""Cycle 878: opt-in VS_VAD_BOOST_START_FRAMES / VS_VAD_BOOST_SMOOTH_START on the real pipecat VADAnalyzer state machine.
Sequences are the per-window Silero confs rebuilt in cycle 877 (docs/voice/probe-runs/cycle877_vad_start_rule_replay.json)."""
import vad_boost
from pipecat.audio.vad.vad_analyzer import VADAnalyzer, VADParams, VADState

C875 = [0.36, 0.79, 0.64, 0.46, 0.43, 0.21, 0.73, 0.29]
C866 = [0.36, 0.61, 0.58, 0.52, 0.55, 0.40]
C862 = [0.52, 0.56, 0.58, 0.40, 0.30]
ECHO = [0.3, 0.6, 0.3, 0.6, 0.3, 0.6, 0.3, 0.6, 0.3, 0.6, 0.3, 0.6]


class _Seq(VADAnalyzer):
    def __init__(self, seq):
        super().__init__(sample_rate=16000, params=VADParams(confidence=0.7, start_secs=0.2, stop_secs=0.8, min_volume=0.0))
        self._seq = list(seq)
        self.set_sample_rate(16000)

    def num_frames_required(self) -> int:
        return 512

    def voice_confidence(self, buffer) -> float:
        return self._seq.pop(0) if self._seq else 0.0


def _started(seq, mark=True, **kw):
    vad_boost.reset()
    if mark:
        vad_boost.mark_bargein()
    v = vad_boost.boosted(_Seq, 0.55, 1.5, **kw)(seq)
    frame = b"\x10\x27" * 512
    states = [v._run_analyzer(frame) for _ in range(len(seq))]
    return VADState.SPEAKING in states, v


def test_baseline_does_not_start_lost_turns():
    for s in (C875, C866, C862):
        assert not _started(s)[0]


def test_opt_in_starts_c875_and_c866():
    for s in (C875, C866):
        ok, v = _started(s, start_frames=4, smooth_start=0.5)
        assert ok
        assert v._vad_start_frames == 6  # restored after the window
    assert vad_boost.stats.get("smooth_windows", 0) >= 1


def test_c862_still_lost():
    assert not _started(C862, start_frames=4, smooth_start=0.5)[0]


def test_echo_like_oscillation_does_not_start():
    assert not _started(ECHO, start_frames=4, smooth_start=0.5)[0]


def test_outside_window_is_baseline():
    assert not _started(C875, mark=False, start_frames=4, smooth_start=0.5)[0]


def test_each_part_alone_is_not_enough_for_c875():
    assert not _started(C875, start_frames=4)[0]
    assert not _started(C875, smooth_start=0.5)[0]


def test_c880_attribution_stats():
    e0 = vad_boost.stats.get("early_starts", 0)
    s0 = vad_boost.stats.get("smooth_windows", 0)
    ok, _ = _started(C875, start_frames=4, smooth_start=0.5)
    assert ok
    assert vad_boost.stats.get("early_starts", 0) == e0 + 1  # one log per early start, not per window
    assert vad_boost.stats.get("smooth_windows", 0) >= s0 + 1
    e1 = vad_boost.stats["early_starts"]
    _started(C875)  # baseline: no opt-ins, no credit
    assert vad_boost.stats.get("early_starts", 0) == e1
