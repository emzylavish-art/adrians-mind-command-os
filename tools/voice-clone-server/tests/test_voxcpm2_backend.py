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


def wav_sample():
    out = io.BytesIO()
    sf.write(out, np.zeros(16000, dtype=np.float32), 16000, format="WAV")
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
