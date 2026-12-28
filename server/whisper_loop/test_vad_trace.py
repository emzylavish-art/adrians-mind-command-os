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


def test_cycle906_zero_fill_share():
    import numpy as np
    from vad_trace import zero_fill_share
    rng = np.random.default_rng(0)
    speech = rng.integers(-3000, 3000, 512).astype(np.int16)
    speech[speech == 0] = 1
    assert zero_fill_share(speech.tobytes()) == 0.0
    chopped = speech.copy(); chopped[100:420] = 0  # one 20 ms 8 kHz chunk upsampled to 16 kHz = 320 samples
    assert abs(zero_fill_share(chopped.tobytes()) - 320 / 512) < 1e-9
    short = speech.copy(); short[10:40] = 0  # 30-sample run: not zero fill
    assert zero_fill_share(short.tobytes()) == 0.0
    assert zero_fill_share(b"") == 0.0
