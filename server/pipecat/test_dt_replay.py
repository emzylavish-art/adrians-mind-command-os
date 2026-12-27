"""Cycle 859: replay helper for dt_span_vals, checked on the real cycle 858 probe log."""
import os

import pytest

from dt_replay import parse_span_vals, replay_text

LOG = os.path.join(os.path.dirname(__file__), "..", "..", "docs", "voice", "probe-runs", "cycle858_r1.out")


def _text():
    return open(LOG).read()


def test_cycle859_parse_real_log():
    spans = parse_span_vals(_text())
    assert [len(s) for s in spans[:2]] == [46, 47]
    assert max(v for v in spans[0] if v is not None) == 14411.0
    assert max(v for v in spans[1] if v is not None) == 8043.0


def test_cycle859_parse_strips_trailing_timestamp():
    spans = parse_span_vals("x VS-BARGEIN dt_span_vals -1,3600,4939 t=1.0")
    assert spans == [[None, 3600.0, 4939.0]]


@pytest.mark.parametrize("floor", [None, "5400"])
def test_cycle859_real_bargein_spans_fire(monkeypatch, floor):
    monkeypatch.delenv("VS_ACOUSTIC_FAST_DT_PEAK_MIN", raising=False)
    env = {} if floor is None else {"VS_ACOUSTIC_FAST_DT_PEAK_MIN": floor}
    res = replay_text(_text(), env)
    assert res[0]["dt_fast_bargeins"] == 1 and res[1]["dt_fast_bargeins"] == 1


def test_cycle859_quiet_span_does_not_fire(monkeypatch):
    monkeypatch.delenv("VS_ACOUSTIC_FAST_DT_PEAK_MIN", raising=False)
    res = replay_text(_text())
    assert res[2]["peak"] < 3500 and res[2]["dt_fast_bargeins"] == 0
