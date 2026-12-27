import whisper_stt as ws


def test_compute_type_default_and_values(monkeypatch):
    monkeypatch.delenv("VS_WHISPER_COMPUTE_TYPE", raising=False)
    assert ws.stt_compute_type() == "float32"  # cycle 834 default
    monkeypatch.setenv("VS_WHISPER_COMPUTE_TYPE", " INT8 ")
    assert ws.stt_compute_type() == "int8"
    monkeypatch.setenv("VS_WHISPER_COMPUTE_TYPE", "fp4; rm -rf /")
    assert ws.stt_compute_type() == "float32"


def test_load_model_keys_by_compute_type(monkeypatch):
    made = []

    class Fake:
        def __init__(self, name, **kw):
            made.append((name, kw["compute_type"]))

    monkeypatch.setattr(ws, "WhisperModel", Fake)
    monkeypatch.setattr(ws, "_CACHE", {})
    monkeypatch.delenv("VS_WHISPER_COMPUTE_TYPE", raising=False)
    a = ws.load_model("tiny.en")
    monkeypatch.setenv("VS_WHISPER_COMPUTE_TYPE", "int8")
    b = ws.load_model("tiny.en")
    assert a is not b and made == [("tiny.en", "float32"), ("tiny.en", "int8")]
    assert set(ws._CACHE) == {"tiny.en", "tiny.en@int8"}
    assert ws.load_model("tiny.en") is b and len(made) == 2
