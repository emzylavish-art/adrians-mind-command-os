import importlib.util
from pathlib import Path

import numpy as np

_spec = importlib.util.spec_from_file_location("nbp", Path(__file__).with_name("narrowband_plural_probe.py"))
nbp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(nbp)


def test_first_pause_end_finds_gap_after_half_second():
    sr = 16000
    tone = 0.2 * np.sin(2 * np.pi * 300 * np.arange(sr) / sr).astype(np.float32)
    x = np.concatenate([tone, np.zeros(int(0.4 * sr), np.float32), tone])
    cut = nbp.first_pause_end(x, sr)
    assert abs(cut - sr) <= int(0.02 * sr)


def test_first_pause_end_no_gap_returns_len():
    sr = 16000
    x = 0.2 * np.ones(2 * sr, np.float32)
    assert nbp.first_pause_end(x, sr) == len(x)
