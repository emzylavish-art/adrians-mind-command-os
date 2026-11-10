"""make_stt/make_tts/make_llm record why a requested real component fell back to its stub."""

import builtins
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import loop  # noqa: E402


def _block_import(monkeypatch, name):
    real = builtins.__import__

    def fake(mod, *a, **k):
        if mod == name:
            raise ImportError(f"blocked {name}")
        return real(mod, *a, **k)

    monkeypatch.setattr(builtins, "__import__", fake)


def test_stt_fallback_reason_recorded(monkeypatch):
    loop.FALLBACKS.clear()
    monkeypatch.setenv("VS_WHISPER_STT", "faster")
    _block_import(monkeypatch, "whisper_stt")
    stt = loop.make_stt()
    assert isinstance(stt, loop.StubWhisperSTT)
    assert "ImportError" in loop.FALLBACKS["stt"]


def test_no_fallback_when_stub_requested(monkeypatch):
    loop.FALLBACKS.clear()
    monkeypatch.delenv("VS_WHISPER_STT", raising=False)
    loop.make_stt()
    assert "stt" not in loop.FALLBACKS


def test_dry_construct_reports_fallbacks(monkeypatch):
    loop.FALLBACKS.clear()
    monkeypatch.setenv("VS_WHISPER_LLM", "llama")
    _block_import(monkeypatch, "llama_cpp")
    out = loop.dry_construct()
    assert out["ok"] is True
    assert "llm" in out["fallbacks"]
