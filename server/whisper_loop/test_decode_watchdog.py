"""Decode watchdog threshold (cycle 818); no model call."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from whisper_stt import _slow_decode_ms  # noqa: E402


def test_default_and_override(monkeypatch):
    monkeypatch.delenv("VS_WHISPER_SLOW_DECODE_MS", raising=False)
    assert _slow_decode_ms() == 3000.0
    monkeypatch.setenv("VS_WHISPER_SLOW_DECODE_MS", "1500")
    assert _slow_decode_ms() == 1500.0
    monkeypatch.setenv("VS_WHISPER_SLOW_DECODE_MS", "junk")
    assert _slow_decode_ms() == 3000.0
