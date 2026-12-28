import pytest

from loop_profile import PROFILES, setting

CAPS = ("VS_WHISPER_THREADS", "VS_LLM_THREADS", "VS_TTS_THREADS")


def _clear(mp):
    for k in CAPS + ("VS_WHISPER_LOOP_PROFILE",):
        mp.delenv(k, raising=False)


def test_shared_box_profile_caps_threads(monkeypatch):
    _clear(monkeypatch)
    monkeypatch.setenv("VS_WHISPER_LOOP_PROFILE", "shared_box")
    from local_llm import llm_threads
    from piper_tts import tts_threads
    from whisper_stt import stt_threads
    assert (stt_threads(), llm_threads(), tts_threads()) == (4, 2, 2)
    assert setting("VS_WHISPER_MODEL") == "" and setting("VS_WHISPER_PREFIX") == ""


def test_shared_box_explicit_env_wins(monkeypatch):
    _clear(monkeypatch)
    monkeypatch.setenv("VS_WHISPER_LOOP_PROFILE", "shared_box")
    monkeypatch.setenv("VS_LLM_THREADS", "3")
    from local_llm import llm_threads
    assert llm_threads() == 3


def test_default_profile_thread_defaults_unchanged(monkeypatch):
    _clear(monkeypatch)
    import os
    from local_llm import llm_threads
    from piper_tts import tts_threads
    from whisper_stt import stt_threads
    assert llm_threads() == 4 and tts_threads() == 0
    assert stt_threads() == min(4, os.cpu_count() or 1)
    for prof in ("default", "fast", "accurate"):
        assert not any(k in PROFILES[prof] for k in CAPS)
