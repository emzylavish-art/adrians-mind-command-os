"""Thread-cap env parsing (cycle 821); no model load."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from local_llm import llm_threads  # noqa: E402
from piper_tts import tts_threads  # noqa: E402


def test_llm_threads(monkeypatch):
    monkeypatch.delenv("VS_LLM_THREADS", raising=False)
    assert llm_threads() == 4
    monkeypatch.setenv("VS_LLM_THREADS", "2")
    assert llm_threads() == 2
    for bad in ("0", "-1", "x", "999"):
        monkeypatch.setenv("VS_LLM_THREADS", bad)
        assert llm_threads() == 4


def test_tts_threads(monkeypatch):
    monkeypatch.delenv("VS_TTS_THREADS", raising=False)
    assert tts_threads() == 0
    monkeypatch.setenv("VS_TTS_THREADS", "2")
    assert tts_threads() == 2
    monkeypatch.setenv("VS_TTS_THREADS", "abc")
    assert tts_threads() == 0
