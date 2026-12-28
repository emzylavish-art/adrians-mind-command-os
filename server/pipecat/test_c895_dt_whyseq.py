"""Cycle 895: per-frame dt trace letters (trace-only diagnostic)."""
import ws_server as w


def test_letter_stamped_strong_and_weak():
    assert w._dt_why_letter(4000.0, {}, 3500.0) == "#"
    assert w._dt_why_letter(100.0, {}, 3500.0) == "+"


def test_letter_reasons():
    for why, ch in (("corr", "c"), ("noerl", "n"), ("nolag", "g"), ("lvl", "l"), ("low", "w")):
        assert w._dt_why_letter(None, {"vs_dt_why": why}, 3500.0) == ch


def test_letter_missing_or_unknown_meta():
    assert w._dt_why_letter(None, None, 3500.0) == "m"
    assert w._dt_why_letter(None, {}, 3500.0) == "m"
    assert w._dt_why_letter(None, {"vs_dt_why": "other"}, 3500.0) == "m"
