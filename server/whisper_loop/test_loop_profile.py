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


def test_cycle780_accurate_profile(monkeypatch):
    for k in ("VS_WHISPER_PREFIX", "VS_WHISPER_CHUNK", "VS_LLM_STRIP_END", "VS_WHISPER_MODEL",
              "VS_WHISPER_SPEC_MS", "VS_WHISPER_SPEC_PROMOTE"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("VS_WHISPER_LOOP_PROFILE", "accurate")
    assert setting("VS_WHISPER_MODEL") == "base.en"
    assert setting("VS_WHISPER_SPEC_MS") == "120" and setting("VS_WHISPER_SPEC_PROMOTE") == "1"
    assert setting("VS_WHISPER_PREFIX") == "1" and setting("VS_WHISPER_CHUNK") == "auto"
    # explicit env still wins over the profile
    monkeypatch.setenv("VS_WHISPER_MODEL", "tiny.en")
    assert setting("VS_WHISPER_MODEL") == "tiny.en"
    # default and fast profiles do not change model or spec
    monkeypatch.delenv("VS_WHISPER_MODEL")
    for prof in ("default", "fast"):
        monkeypatch.setenv("VS_WHISPER_LOOP_PROFILE", prof)
        assert setting("VS_WHISPER_MODEL") == "" and setting("VS_WHISPER_SPEC_MS") == ""


def test_cycle780_accurate_profile_reaches_stt(monkeypatch):
    pytest.importorskip("faster_whisper")
    from whisper_stt import FasterWhisperSTT
    for k in ("VS_WHISPER_MODEL", "VS_WHISPER_SPEC_MS", "VS_WHISPER_SPEC_PROMOTE", "VS_WHISPER_PREFIX"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("VS_WHISPER_LOOP_PROFILE", "accurate")
    stt = FasterWhisperSTT()
    assert stt.model_name == "base.en" and stt.spec_ms == 120.0 and stt.spec_promote and stt.prefix
    monkeypatch.setenv("VS_WHISPER_LOOP_PROFILE", "default")
    stt = FasterWhisperSTT()
    assert stt.model_name == "tiny.en" and stt.spec_ms is None and not stt.spec_promote and not stt.prefix


def test_cycle930_accurate_profile_spec_hold(monkeypatch):
    for k in ("VS_WHISPER_SPEC_TAIL_MIN_VOICED_MS", "VS_WHISPER_SPEC_RESUME_MIN_MS"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("VS_WHISPER_LOOP_PROFILE", "accurate")
    assert setting("VS_WHISPER_SPEC_TAIL_MIN_VOICED_MS") == "60"
    assert setting("VS_WHISPER_SPEC_RESUME_MIN_MS") == "60"
    # explicit env (including 0 = old behaviour) still wins
    monkeypatch.setenv("VS_WHISPER_SPEC_RESUME_MIN_MS", "0")
    assert setting("VS_WHISPER_SPEC_RESUME_MIN_MS") == "0"
    for prof in ("default", "fast", "shared_box"):
        monkeypatch.setenv("VS_WHISPER_LOOP_PROFILE", prof)
        assert setting("VS_WHISPER_SPEC_TAIL_MIN_VOICED_MS") == ""
