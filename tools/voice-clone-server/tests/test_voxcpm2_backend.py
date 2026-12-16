import io
import numpy as np
import soundfile as sf

from backends.voxcpm2 import VoxCPM2Backend


class FakeTts:
    sample_rate = 48000


class FakeModel:
    def __init__(self):
        self.tts_model = FakeTts()
        self.calls = []

    def generate(self, **kwargs):
        self.calls.append(kwargs)
        return np.zeros(4800, dtype=np.float32)


def wav_sample(sample_rate=16000, duration_seconds=1):
    out = io.BytesIO()
    sf.write(out, np.zeros(sample_rate * duration_seconds, dtype=np.float32), sample_rate, format="WAV")
    return out.getvalue()


def test_reference_voice_persists_and_synthesizes(tmp_path):
    model = FakeModel()
    backend = VoxCPM2Backend(model=model, data_dir=str(tmp_path))
    backend.create_voice(voice_id="loc_testvoice", name="Test", profile_id=None, audio=wav_sample(), filename="sample.wav")
    audio, mime = backend.tts(voice_id="loc_testvoice", text="Hello there.", format="wav")
    assert mime == "audio/wav"
    assert audio[:4] == b"RIFF"
    assert model.calls[0]["reference_wav_path"].endswith("loc_testvoice.wav")
    restored = VoxCPM2Backend(model=model, data_dir=str(tmp_path))
    assert restored.health()["saved_voice_count"] == 1
    assert restored.delete_voice("loc_testvoice") is True
    assert restored.health()["saved_voice_count"] == 0


def test_speak_works_without_a_reference_voice(tmp_path, monkeypatch):
    model = FakeModel()
    monkeypatch.delenv("VOICE_CLONE_DEFAULT_REFERENCE_WAV", raising=False)
    monkeypatch.setenv("VOICE_CLONE_DEFAULT_VOICE_DESCRIPTION", "Warm, calm narrator")
    backend = VoxCPM2Backend(model=model, data_dir=str(tmp_path))
    audio, mime = backend.speak(text="Hello from Adrian.")
    assert mime == "audio/wav"
    assert audio[:4] == b"RIFF"
    assert model.calls[0]["text"].startswith("(Warm, calm narrator)")


def test_reference_audio_rejects_extreme_rate_and_duration(tmp_path):
    backend = VoxCPM2Backend(model=FakeModel(), data_dir=str(tmp_path))
    for sample in (wav_sample(sample_rate=384000), wav_sample(sample_rate=8000, duration_seconds=61)):
        try:
            backend.create_voice(voice_id="loc_invalid", name="Invalid", profile_id=None, audio=sample, filename="sample.wav")
        except ValueError as exc:
            assert "1–60 seconds at 8–192 kHz" in str(exc)
        else:
            raise AssertionError("unsupported reference audio must be rejected")
