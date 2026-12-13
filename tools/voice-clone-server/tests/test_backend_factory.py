from backends.pocket_tts import PocketTTSBackend
from app import build_backend


def test_factory_selects_pocket_tts_without_implicit_weight_download(monkeypatch, tmp_path):
    monkeypatch.setenv("VOICE_CLONE_BACKEND", "pocket-tts")
    monkeypatch.delenv("VOICE_CLONE_POCKET_AUTO_LOAD", raising=False)
    monkeypatch.setenv("VOICE_CLONE_DATA_DIR", str(tmp_path))
    backend = build_backend()
    assert isinstance(backend, PocketTTSBackend)
    health = backend.health()
    assert health["weights_loaded"] is False
    assert health["ok"] is False


def test_factory_accepts_underscore_alias_for_pocket_tts(monkeypatch, tmp_path):
    monkeypatch.setenv("VOICE_CLONE_BACKEND", "pocket_tts")
    monkeypatch.delenv("VOICE_CLONE_POCKET_AUTO_LOAD", raising=False)
    monkeypatch.setenv("VOICE_CLONE_DATA_DIR", str(tmp_path))
    assert isinstance(build_backend(), PocketTTSBackend)
