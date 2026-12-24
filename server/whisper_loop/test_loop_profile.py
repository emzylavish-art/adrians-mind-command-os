import pytest

from loop_profile import setting


def test_default_profile_leaves_all_off(monkeypatch):
    for k in ("VS_WHISPER_LOOP_PROFILE", "VS_WHISPER_PREFIX", "VS_WHISPER_CHUNK", "VS_LLM_STRIP_END"):
        monkeypatch.delenv(k, raising=False)
    assert setting("VS_WHISPER_PREFIX") == "" and setting("VS_WHISPER_CHUNK") == ""


def test_fast_profile_turns_on_all_three(monkeypatch):
    for k in ("VS_WHISPER_PREFIX", "VS_WHISPER_CHUNK", "VS_LLM_STRIP_END"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("VS_WHISPER_LOOP_PROFILE", "fast")
    assert (setting("VS_WHISPER_PREFIX"), setting("VS_WHISPER_CHUNK"), setting("VS_LLM_STRIP_END")) == ("1", "auto", "1")


def test_explicit_variable_wins(monkeypatch):
    monkeypatch.setenv("VS_WHISPER_LOOP_PROFILE", "fast")
    monkeypatch.setenv("VS_WHISPER_PREFIX", "0")
    assert setting("VS_WHISPER_PREFIX") == "0"


def test_fast_profile_reaches_stt(monkeypatch):
    pytest.importorskip("faster_whisper")
    from whisper_stt import FasterWhisperSTT
    for k in ("VS_WHISPER_PREFIX", "VS_WHISPER_CHUNK"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("VS_WHISPER_LOOP_PROFILE", "fast")
    stt = FasterWhisperSTT()
    assert stt.prefix is True and stt.chunk_auto is True


def test_unknown_profile_rejected(monkeypatch):
    monkeypatch.delenv("VS_WHISPER_PREFIX", raising=False)
    monkeypatch.setenv("VS_WHISPER_LOOP_PROFILE", "turbo")
    with pytest.raises(ValueError):
        setting("VS_WHISPER_PREFIX")


def test_profile_whitespace_case_and_empty_normalized(monkeypatch):
    for k in ("VS_WHISPER_PREFIX", "VS_WHISPER_CHUNK", "VS_LLM_STRIP_END"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("VS_WHISPER_LOOP_PROFILE", "   ")
    assert setting("VS_WHISPER_PREFIX", "fallback") == "fallback"
    monkeypatch.setenv("VS_WHISPER_LOOP_PROFILE", "")
    assert setting("VS_WHISPER_CHUNK", "off") == "off"
    monkeypatch.setenv("VS_WHISPER_LOOP_PROFILE", "  FAST  ")
    assert (setting("VS_WHISPER_PREFIX"), setting("VS_WHISPER_CHUNK"), setting("VS_LLM_STRIP_END")) == ("1", "auto", "1")

def test_invalid_setting_name_rejected():
    for bad in ("", "   ", None, 123, ["VS_WHISPER_PREFIX"]):
        with pytest.raises(ValueError):
            setting(bad)  # type: ignore[arg-type]


def test_cycle557_setting_strips_name_whitespace(monkeypatch):
    monkeypatch.setenv("VS_WHISPER_LOOP_PROFILE", "fast")
    monkeypatch.delenv("VS_WHISPER_PREFIX", raising=False)
    assert setting("  VS_WHISPER_PREFIX  ") == "1"
    monkeypatch.setenv("VS_WHISPER_PREFIX", "0")
    assert setting("  VS_WHISPER_PREFIX  ") == "0"
