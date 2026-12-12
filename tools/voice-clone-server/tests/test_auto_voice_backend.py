from backends.auto import AutoVoiceBackend


class FakeEngine:
    def __init__(self, name, *, speak_result=None, speak_error=None):
        self.name = name
        self.speak_result = speak_result
        self.speak_error = speak_error
        self.tts_calls = 0

    def health(self):
        return {"ok": True, "backend": self.name, "watermark": {"enabled": False, "name": None, "note": "test"}}

    def speak(self, *, text):
        if self.speak_error:
            raise RuntimeError(self.speak_error)
        return self.speak_result

    def create_voice(self, **kwargs):
        return "voice-1"

    def delete_voice(self, voice_id):
        return True

    def tts(self, **kwargs):
        self.tts_calls += 1
        raise RuntimeError("clone engine failed")


def test_auto_router_uses_qwen_first_then_kokoro_for_default_speak_only(monkeypatch):
    monkeypatch.delenv("VOICE_CLONE_DEFAULT_REFERENCE_WAV", raising=False)
    qwen = FakeEngine("qwen3-tts", speak_error="primary unavailable")
    kokoro = FakeEngine("kokoro", speak_result=(b"R" * 64, "audio/wav", "kokoro"))
    router = AutoVoiceBackend(qwen=qwen, kokoro=kokoro)
    audio, mime, engine = router.speak(text="Hello.")
    assert audio == b"R" * 64
    assert mime == "audio/wav"
    assert engine == "kokoro"


def test_auto_router_never_substitutes_kokoro_for_a_saved_cloned_voice(monkeypatch):
    monkeypatch.delenv("VOICE_CLONE_DEFAULT_REFERENCE_WAV", raising=False)
    qwen = FakeEngine("qwen3-tts", speak_result=(b"R" * 64, "audio/wav", "qwen3-tts"))
    kokoro = FakeEngine("kokoro", speak_result=(b"K" * 64, "audio/wav", "kokoro"))
    router = AutoVoiceBackend(qwen=qwen, kokoro=kokoro)
    try:
        router.tts(voice_id="owner-voice", text="Hello.", format="wav")
    except RuntimeError:
        pass
    else:
        raise AssertionError("clone TTS must fail rather than substitute Kokoro")
    assert kokoro.tts_calls == 0


def test_auto_router_does_not_replace_a_configured_default_reference_voice(monkeypatch):
    monkeypatch.setenv("VOICE_CLONE_DEFAULT_REFERENCE_WAV", "/voice/owner.wav")
    qwen = FakeEngine("qwen3-tts", speak_error="primary unavailable")
    kokoro = FakeEngine("kokoro", speak_result=(b"K" * 64, "audio/wav", "kokoro"))
    router = AutoVoiceBackend(qwen=qwen, kokoro=kokoro)
    try:
        router.speak(text="Hello.")
    except RuntimeError as exc:
        assert "not substituted" in str(exc).lower()
    else:
        raise AssertionError("configured reference voice must not switch to a generic fallback")
