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


def test_preload_warmup_calls_stt_warmup(monkeypatch):
    import whisper_stt

    loop.FALLBACKS.clear()
    monkeypatch.setenv("VS_WHISPER_STT", "faster")
    monkeypatch.delenv("VS_WHISPER_TTS", raising=False)
    monkeypatch.delenv("VS_WHISPER_LLM", raising=False)

    calls = {"load": [], "warmup": []}
    monkeypatch.setattr(whisper_stt, "load_model", lambda name="tiny.en": calls["load"].append(name))
    monkeypatch.setattr(whisper_stt, "warmup_model", lambda name="tiny.en": (calls["warmup"].append(name), 12.3)[1])

    out_no = loop.preload_models(warmup=False)
    assert out_no["warmup"] is False
    assert out_no["warmup_ms"] == {}
    assert calls["load"] == ["tiny.en"] and calls["warmup"] == []

    out_yes = loop.preload_models(warmup=True)
    assert out_yes["warmup"] is True
    assert out_yes["warmup_ms"] == {"stt": 12.3}
    assert calls["warmup"] == ["tiny.en"]

def test_cycle568_preload_models_clamps_negative_clock_delta(monkeypatch):
    import time
    import loop
    import whisper_stt

    loop.FALLBACKS.clear()
    monkeypatch.setenv("VS_WHISPER_STT", "faster")
    monkeypatch.delenv("VS_WHISPER_TTS", raising=False)
    monkeypatch.delenv("VS_WHISPER_LLM", raising=False)
    monkeypatch.setattr(whisper_stt, "load_model", lambda name="tiny.en": None)

    # Outer t0=100.0, inner t0=50.0, inner t1=49.0, outer t1=99.0
    ticks = iter([100.0, 50.0, 49.0, 99.0])
    monkeypatch.setattr(time, "perf_counter", lambda: next(ticks))

    out = loop.preload_models(parallel=False, warmup=False)
    assert out["load_ms"]["stt"] == 0.0
    assert out["wall_ms"] == 0.0

