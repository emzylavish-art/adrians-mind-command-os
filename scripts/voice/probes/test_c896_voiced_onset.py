"""Cycle 896: voiced-onset offset skips a low breath/noise floor that the 200-RMS leading-silence check counts as speech."""
import sys, pathlib
import numpy as np
import pytest
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import pipecat_ws_handoff_ambient_acoustic_bargein_probe as P


def _clip(parts):
    return np.concatenate([np.full(160 * n, a, dtype=np.float32) * (np.arange(160 * n) % 2 * 2 - 1) for n, a in parts])


def test_breath_floor_counted_by_leading_silence_not_voiced():
    c = _clip([(5, 0.0), (11, 250.0), (10, 6000.0)])
    assert P._leading_silence_ms(c, 8000, 160) == 100.0
    assert P._voiced_onset_ms(c, 8000, 160) == 320.0


def test_voiced_none_and_short():
    assert P._voiced_onset_ms(np.zeros(1600, np.float32), 8000, 160) == 0.0
    assert P._voiced_onset_ms(np.zeros(10, np.float32), 8000, 160) == 0.0


def test_voiced_rejects_nonfinite():
    c = np.zeros(320, np.float32); c[3] = np.nan
    with pytest.raises(ValueError):
        P._voiced_onset_ms(c, 8000, 160)
