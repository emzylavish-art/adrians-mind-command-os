import sys, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from vad_trace import summarize, traced


def test_summarize_causes_and_gap():
    rows = [(0.0, 0.9, 0.8), (0.032, 0.5, 0.8), (0.064, 0.9, 0.3), (0.400, 0.2, 0.1)]
    s = summarize(rows, 0.7, 0.6)
    assert s["n"] == 4 and s["low_conf"] == 2 and s["low_vol_only"] == 1
    assert abs(s["gap_max_ms"] - 336.0) < 0.01


def test_summarize_empty():
    assert summarize([], 0.7, 0.6)["gap_max_ms"] == 0.0


def test_traced_silero_constructs_and_records():
    import numpy as np
    from pipecat.audio.vad.silero import SileroVADAnalyzer
    from pipecat.audio.vad.vad_analyzer import VADParams
    cls = traced(SileroVADAnalyzer)
    a = cls(sample_rate=16000, params=VADParams(stop_secs=0.3))
    a.set_sample_rate(16000)
    buf = (np.zeros(16000, dtype=np.int16)).tobytes()
    a._run_analyzer(buf)
    assert len(a.vs_trace) > 0 and a.vs_stops == 0
