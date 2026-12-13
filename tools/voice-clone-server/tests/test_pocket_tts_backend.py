import io
import json
from pathlib import Path
from unittest.mock import patch

import numpy as np
import pytest
import soundfile as sf

from backends.pocket_tts import PocketTTSBackend


def wav_sample(seconds=1, sample_rate=24_000):
    buffer = io.BytesIO()
    sf.write(buffer, np.zeros(int(seconds * sample_rate), dtype=np.float32), sample_rate, format="WAV")
    return buffer.getvalue()


class FakePocketModel:
    sample_rate = 24_000
    has_voice_cloning = True

    def __init__(self):
        self.states = []
        self.generated = []

    def get_state_for_audio_prompt(self, source):
        state = {"source": str(source)}
        self.states.append(state)
        return state

    def generate_audio(self, voice_state, text):
        self.generated.append((voice_state, text))
        return np.zeros(self.sample_rate, dtype=np.float32)


def export_state(state, path):
    Path(path).write_text(json.dumps(state), encoding="utf-8")


def backend(tmp_path, model=None, **kwargs):
    return PocketTTSBackend(data_dir=tmp_path, model=model, export_state=export_state, **kwargs)


def test_health_and_default_speak_use_cpu_model(tmp_path):
    model = FakePocketModel()
    engine = backend(tmp_path, model=model)
    health = engine.health()
    assert health["ok"] is True
    assert health["backend"] == "pocket-tts"
    assert health["weights_loaded"] is True
    assert health["clone_ready"] is True
    assert health["speak_ready"] is True
    audio, mime, engine_name = engine.speak("Hello from Pocket TTS.")
    samples, rate = sf.read(io.BytesIO(audio))
    assert mime == "audio/wav"
    assert engine_name == "pocket-tts"
    assert rate == model.sample_rate
    assert samples.size == model.sample_rate
    assert model.generated[-1][0]["source"] == "alba"


def test_create_voice_persists_reference_and_exported_voice_state(tmp_path):
    model = FakePocketModel()
    engine = backend(tmp_path, model=model)
    created = engine.create_voice(
        voice_id="loc_abc123456789",
        name="Approved voice",
        profile_id="profile-a",
        audio=wav_sample(),
        filename="sample.wav",
    )
    assert created["voice_id"] == "loc_abc123456789"
    root = tmp_path / "pocket-tts"
    assert (root / "loc_abc123456789.wav").is_file()
    assert (root / "loc_abc123456789.safetensors").is_file()
    assert (root / "profiles.json").is_file()
    assert any(row["voice_id"] == "loc_abc123456789" for row in engine.list_voices())
    audio, mime = engine.tts("loc_abc123456789", "Speak with the approved voice.")
    assert mime == "audio/wav"
    assert sf.read(io.BytesIO(audio))[1] == model.sample_rate
    assert model.generated[-1][0]["source"].endswith("loc_abc123456789.wav")


def test_saved_voice_state_is_restored_after_backend_restart(tmp_path):
    first_model = FakePocketModel()
    first = backend(tmp_path, model=first_model)
    first.create_voice("loc_restart1234", "Saved", "profile-b", wav_sample(), "sample.wav")

    second_model = FakePocketModel()
    second = backend(tmp_path, model=second_model)
    audio, mime = second.tts("loc_restart1234", "After restart.")
    assert mime == "audio/wav"
    assert audio.startswith(b"RIFF")
    assert second_model.states[-1]["source"].endswith("loc_restart1234.safetensors")


def test_delete_voice_removes_private_profile_files(tmp_path):
    engine = backend(tmp_path, model=FakePocketModel())
    engine.create_voice("loc_delete12345", "Delete me", None, wav_sample(), "sample.wav")
    root = tmp_path / "pocket-tts"
    assert engine.delete_voice("loc_delete12345") is True
    assert not (root / "loc_delete12345.wav").exists()
    assert not (root / "loc_delete12345.safetensors").exists()
    assert "loc_delete12345" not in engine._voices
    assert engine.delete_voice("loc_delete12345") is False


def test_voice_creation_rejects_invalid_id_and_missing_clone_weights(tmp_path):
    engine = backend(tmp_path, model=FakePocketModel())
    with pytest.raises(ValueError, match="Invalid voice id"):
        engine.create_voice("../escape", "Unsafe", None, wav_sample(), "sample.wav")

    model = FakePocketModel()
    model.has_voice_cloning = False
    no_clone = backend(tmp_path / "no-clone", model=model)
    with pytest.raises(RuntimeError, match="does not expose voice-cloning weights"):
        no_clone.create_voice("loc_noclone123", "No clone", None, wav_sample(), "sample.wav")


def test_unloaded_backend_does_not_download_or_load_weights_implicitly(tmp_path):
    engine = backend(tmp_path, load_enabled=False)
    assert engine.health()["weights_loaded"] is False
    assert engine.health()["ok"] is False
    with pytest.raises(RuntimeError, match="VOICE_CLONE_POCKET_AUTO_LOAD=1"):
        engine.tts("alba", "Do not load implicitly.")


def test_mp3_requires_ffmpeg_and_invalid_text_is_rejected(tmp_path):
    engine = backend(tmp_path, model=FakePocketModel())
    with patch("backends.pocket_tts.shutil.which", return_value=None):
        with pytest.raises(RuntimeError, match="requires ffmpeg"):
            engine.tts("alba", "MP3 output.", format="mp3")
    with pytest.raises(ValueError, match="between 1 and 500"):
        engine.tts("alba", "   ")


def test_profile_metadata_symlink_is_rejected(tmp_path):
    root = tmp_path / "pocket-tts"
    root.mkdir()
    victim = tmp_path / "outside.json"
    victim.write_text("{}", encoding="utf-8")
    (root / "profiles.json").symlink_to(victim)
    engine = backend(tmp_path, model=FakePocketModel())
    assert engine.list_voices()[0]["voice_id"] == "alba"
    assert "symlink" in (engine.health()["load_error"] or "")
    assert victim.read_text(encoding="utf-8") == "{}"


def test_profile_save_failure_rolls_back_created_voice_files(tmp_path):
    engine = backend(tmp_path, model=FakePocketModel())
    with patch.object(engine, "_save_profiles", side_effect=OSError("disk full")):
        with pytest.raises(RuntimeError, match="metadata could not be saved"):
            engine.create_voice("loc_rollback123", "Rollback", None, wav_sample(), "sample.wav")
    root = tmp_path / "pocket-tts"
    assert not (root / "loc_rollback123.wav").exists()
    assert not (root / "loc_rollback123.safetensors").exists()
    assert "loc_rollback123" not in engine._voices
