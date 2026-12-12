import io
import json
import numpy as np
import soundfile as sf
import pytest

from backends.cosyvoice3 import CosyVoice3Backend


class FakeCosyVoice3:
    sample_rate = 24000

    def __init__(self):
        self.calls = []

    def inference_cross_lingual(self, *, tts_text, prompt_wav, stream=False, speed=1.0):
        self.calls.append({"tts_text": tts_text, "prompt_wav": prompt_wav, "stream": stream, "speed": speed})
        yield {"tts_speech": np.ones((1, 2400), dtype=np.float32) * 0.01}


def sample_wav(seconds=1.0, sample_rate=16000):
    output = io.BytesIO()
    samples = np.zeros(int(seconds * sample_rate), dtype=np.float32)
    sf.write(output, samples, sample_rate, format="WAV", subtype="PCM_16")
    return output.getvalue()


def test_profile_reference_is_persisted_and_used_for_synthesis(tmp_path):
    model = FakeCosyVoice3()
    backend = CosyVoice3Backend(model=model, data_dir=str(tmp_path))
    voice_id = "loc_testvoice"
    assert backend.create_voice(voice_id=voice_id, name="Test voice", profile_id="profile-1",
                                audio=sample_wav(), filename="sample.wav") == voice_id
    audio, mime = backend.tts(voice_id=voice_id, text="Hello from Adrian.", format="wav")
    assert audio[:4] == b"RIFF"
    assert mime == "audio/wav"
    assert model.calls == [{
        "tts_text": "Hello from Adrian.",
        "prompt_wav": str(tmp_path / "cosyvoice3-voices" / (voice_id + ".wav")),
        "stream": False, "speed": 1.0,
    }]
    saved = json.loads((tmp_path / "cosyvoice3-voices.json").read_text("utf-8"))
    assert saved[voice_id]["filename"] == voice_id + ".wav"
    restored = CosyVoice3Backend(model=model, data_dir=str(tmp_path))
    assert restored.health()["saved_voice_count"] == 1
    assert restored.delete_voice(voice_id) is True
    assert restored.health()["saved_voice_count"] == 0


def test_speak_requires_an_explicit_authorised_default_reference(tmp_path, monkeypatch):
    model = FakeCosyVoice3()
    reference = tmp_path / "authorised-default.wav"
    reference.write_bytes(sample_wav())
    monkeypatch.setenv("VOICE_CLONE_DEFAULT_REFERENCE_WAV", str(reference))
    backend = CosyVoice3Backend(model=model, data_dir=str(tmp_path))
    assert backend.health()["speak_ready"] is True
    audio, mime, engine = backend.speak(text="Hello.")
    assert audio[:4] == b"RIFF"
    assert mime == "audio/wav"
    assert engine == "cosyvoice3"
    assert model.calls[0]["prompt_wav"] == str(reference)


def test_unconfigured_backend_does_not_download_or_import_model(tmp_path, monkeypatch):
    monkeypatch.delenv("VOICE_CLONE_COSYVOICE_AUTO_LOAD", raising=False)
    monkeypatch.delenv("VOICE_CLONE_COSYVOICE_MODEL_DIR", raising=False)
    backend = CosyVoice3Backend(data_dir=str(tmp_path), model_dir=str(tmp_path / "missing"), load_enabled=True)
    assert backend.health()["ok"] is False
    assert "automatic model downloads are disabled" in backend.health()["load_error"].lower()
    with pytest.raises(RuntimeError, match="Automatic model downloads are disabled"):
        backend.create_voice(
            voice_id="loc_testvoice",
            name="No model",
            profile_id=None,
            audio=b"x",
            filename="sample.wav",
        )


def test_invalid_reference_audio_is_rejected(tmp_path):
    backend = CosyVoice3Backend(model=FakeCosyVoice3(), data_dir=str(tmp_path))
    with pytest.raises(ValueError, match="valid WAV or FLAC"):
        backend.create_voice(voice_id="loc_testvoice", name="Bad", profile_id=None,
                             audio=b"not-audio" * 16, filename="bad.bin")


def test_duplicate_voice_id_cannot_overwrite_a_saved_reference(tmp_path):
    backend = CosyVoice3Backend(model=FakeCosyVoice3(), data_dir=str(tmp_path))
    args = {"voice_id": "loc_testvoice", "name": "Test", "profile_id": None,
            "audio": sample_wav(), "filename": "sample.wav"}
    backend.create_voice(**args)
    with pytest.raises(ValueError, match="already exists"):
        backend.create_voice(**args)


def test_delete_keeps_saved_profile_when_metadata_write_fails(tmp_path, monkeypatch):
    backend = CosyVoice3Backend(model=FakeCosyVoice3(), data_dir=str(tmp_path))
    backend.create_voice(voice_id="loc_testvoice", name="Test", profile_id=None,
                         audio=sample_wav(), filename="sample.wav")
    original = backend._save_profiles
    monkeypatch.setattr(backend, "_save_profiles", lambda: (_ for _ in ()).throw(OSError("synthetic storage failure")))
    with pytest.raises(OSError, match="synthetic storage failure"):
        backend.delete_voice("loc_testvoice")
    assert backend.health()["saved_voice_count"] == 1
    monkeypatch.setattr(backend, "_save_profiles", original)


def test_explicit_auto_load_uses_only_the_existing_local_model_directory(tmp_path, monkeypatch):
    import sys
    from types import ModuleType

    model_dir = tmp_path / "pre-downloaded-model"
    model_dir.mkdir()
    fake_model = FakeCosyVoice3()
    loaded = []

    package = ModuleType("cosyvoice")
    package.__path__ = []
    cli = ModuleType("cosyvoice.cli")
    cli.__path__ = []
    module = ModuleType("cosyvoice.cli.cosyvoice")

    def load_model(*, model_dir):
        loaded.append(model_dir)
        return fake_model

    module.CosyVoice3 = load_model
    monkeypatch.setitem(sys.modules, "cosyvoice", package)
    monkeypatch.setitem(sys.modules, "cosyvoice.cli", cli)
    monkeypatch.setitem(sys.modules, "cosyvoice.cli.cosyvoice", module)
    backend = CosyVoice3Backend(
        data_dir=str(tmp_path / "data"),
        model_dir=str(model_dir),
        load_enabled=True,
    )
    assert backend.health()["ok"] is True
    assert loaded == [str(model_dir)]
