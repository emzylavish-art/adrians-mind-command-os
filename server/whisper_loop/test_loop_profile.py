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


def test_cycle717_profiles_immutable_and_setting_bounds(monkeypatch):
    from loop_profile import PROFILES, _MAX_NAME_CHARS, _MAX_VALUE_CHARS

    # PROFILES and its inner maps are read-only
    with pytest.raises(TypeError):
        PROFILES["custom"] = {}  # type: ignore[index]
    with pytest.raises(TypeError):
        PROFILES["fast"]["VS_WHISPER_PREFIX"] = "0"  # type: ignore[index]

    # NUL byte or overly long setting names rejected
    with pytest.raises(ValueError):
        setting("VS_WHISPER\x00_PREFIX")
    with pytest.raises(ValueError):
        setting("A" * (_MAX_NAME_CHARS + 1))

    # Non-str fallback rejected
    with pytest.raises(TypeError):
        setting("VS_WHISPER_PREFIX", 123)  # type: ignore[arg-type]

    # Oversized environment values are bounded
    monkeypatch.setenv("VS_WHISPER_PREFIX", "x" * (_MAX_VALUE_CHARS + 500))
    got = setting("VS_WHISPER_PREFIX")
    assert len(got) == _MAX_VALUE_CHARS and got == "x" * _MAX_VALUE_CHARS


def test_cycle742_setting_rejects_ascii_control_chars():
    for bad in ("VS_WHISPER\n_PREFIX", "VS_WHISPER\r_PREFIX", "VS_WHISPER\x1b_PREFIX", "VS_WHISPER\x7f_PREFIX"):
        with pytest.raises(ValueError):
            setting(bad)
