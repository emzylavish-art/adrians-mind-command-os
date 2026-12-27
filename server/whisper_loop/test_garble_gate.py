"""Garbled-decode gate (cycle 817): pure-function checks, no model call."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from whisper_stt import _looks_garbled  # noqa: E402


def test_rejects_seen_garbage():
    assert _looks_garbled("']),dL579Balt'")
    assert _looks_garbled("]),dL579Balt")


def test_keeps_real_transcripts():
    for t in ["What is the weather like in Lagos?", "And so am I, fellow Americans!",
              "Meet me at 5 PM.", "It's 20% off, about $15.", "and so my fellow America.",
              "Call 0803 555 1234 please", "Thank you."]:
        assert not _looks_garbled(t), t


def test_opt_out(monkeypatch):
    monkeypatch.setenv("VS_WHISPER_GARBLE_GATE", "0")
    assert not _looks_garbled("]),dL579Balt")
