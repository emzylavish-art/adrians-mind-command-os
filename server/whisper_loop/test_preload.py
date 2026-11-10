"""preload_models loads only env-selected models and records failures without raising."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import loop  # noqa: E402


def test_preload_nothing_selected(monkeypatch):
    for k in ("VS_WHISPER_STT", "VS_WHISPER_TTS", "VS_WHISPER_LLM"):
        monkeypatch.delenv(k, raising=False)
    out = loop.preload_models()
    assert out["load_ms"] == {} and out["errors"] == {}


def test_preload_failure_recorded(monkeypatch, tmp_path):
    import local_llm

    loop.FALLBACKS.clear()
    monkeypatch.delenv("VS_WHISPER_STT", raising=False)
    monkeypatch.delenv("VS_WHISPER_TTS", raising=False)
    monkeypatch.setenv("VS_WHISPER_LLM", "llama")

    def boom(*a, **k):
        raise RuntimeError("no model")

    monkeypatch.setattr(local_llm, "load_llm", boom)
    out = loop.preload_models()
    assert "llm" in out["errors"]
    assert "preload failed" in loop.FALLBACKS["llm"]
