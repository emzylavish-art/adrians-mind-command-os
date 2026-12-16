import io
import numpy as np
import soundfile as sf

from backends.qwen3_tts import Qwen3TTSBackend


class FakeQwenModel:
    def __init__(self):
        self.calls = []

    def get_supported_speakers(self):
        return ["Ryan", "Vivian"]

    def generate_custom_voice(self, **kwargs):
        self.calls.append(("custom", kwargs))
        return [np.ones(2400, dtype=np.float32) * 0.01], 24000

    def generate_voice_clone(self, **kwargs):
        self.calls.append(("clone", kwargs))
        return [np.ones(2400, dtype=np.float32) * 0.01], 24000


def wav_sample(sample_rate=24000):
    output = io.BytesIO()
    sf.write(output, np.zeros(sample_rate, dtype=np.float32), sample_rate, format="WAV")
    return output.getvalue()


def test_qwen_custom_speak_and_clone_profile(tmp_path, monkeypatch):
    monkeypatch.delenv("VOICE_CLONE_DEFAULT_REFERENCE_WAV", raising=False)
    custom = FakeQwenModel()
    base = FakeQwenModel()
    backend = Qwen3TTSBackend(custom_model=custom, base_model=base, data_dir=str(tmp_path))
    audio, mime, engine = backend.speak(text="Hello from Adrian.")
    assert mime == "audio/wav"
    assert engine == "qwen3-tts"
    assert audio[:4] == b"RIFF"
    assert custom.calls[0][0] == "custom"
    backend.create_voice(voice_id="voice_test", name="Owner voice", profile_id="profile-1", audio=wav_sample(), filename="sample.wav")
    cloned, cloned_mime = backend.tts(voice_id="voice_test", text="Good morning.", format="wav")
    assert cloned_mime == "audio/wav"
    assert cloned[:4] == b"RIFF"
    assert base.calls[0][0] == "clone"
    assert base.calls[0][1]["x_vector_only_mode"] is True
    restored = Qwen3TTSBackend(custom_model=custom, base_model=base, data_dir=str(tmp_path))
    assert restored.health()["saved_voice_count"] == 1
    assert restored.delete_voice("voice_test") is True


def test_qwen_voice_clone_requires_base_model_when_not_configured(tmp_path):
    backend = Qwen3TTSBackend(data_dir=str(tmp_path), load_enabled=False)
    try:
        backend.create_voice(voice_id="voice_test", name="Owner voice", profile_id=None, audio=wav_sample(), filename="sample.wav")
    except RuntimeError as exc:
        assert "not loaded" in str(exc).lower()
    else:
        raise AssertionError("voice creation should require the base model")


def test_qwen_reference_audio_rejects_extreme_sample_rates():
    try:
        Qwen3TTSBackend._decode_reference(wav_sample(sample_rate=384000), "sample.wav")
    except ValueError as exc:
        assert "8–192 kHz" in str(exc)
    else:
        raise AssertionError("reference audio above 192 kHz must be rejected")
