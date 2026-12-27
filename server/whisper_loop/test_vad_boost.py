import vad_boost


class _P:
    def __init__(self):
        self.confidence = 0.7


class _Base:
    def __init__(self):
        self._params = _P()
        self.seen = []

    def _run_analyzer(self, buffer):
        self.seen.append(self._params.confidence)
        return "ok"


def test_no_mark_keeps_threshold():
    vad_boost.reset()
    v = vad_boost.boosted(_Base, 0.55, 1.5)()
    v._run_analyzer(b"")
    assert v.seen == [0.7] and v._params.confidence == 0.7


def test_window_lowers_then_restores():
    vad_boost.reset()
    v = vad_boost.boosted(_Base, 0.55, 1.5)()
    vad_boost.mark_bargein()
    v._run_analyzer(b"")
    assert v.seen == [0.55]
    assert v._params.confidence == 0.7
    assert vad_boost.stats["boosted_windows"] == 1


def test_expired_window():
    vad_boost.reset()
    vad_boost.mark_bargein(t=0.0)
    assert not vad_boost.in_window(1.5, now=1.6)
    assert vad_boost.in_window(1.5, now=1.4)


def test_never_raises_threshold():
    vad_boost.reset()
    v = vad_boost.boosted(_Base, 0.9, 1.5)()
    vad_boost.mark_bargein()
    v._run_analyzer(b"")
    assert v.seen == [0.7]
