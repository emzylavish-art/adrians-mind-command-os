import numpy as np

from backends.kokoro import KokoroBackend


class FakePipeline:
    def __call__(self, text, voice):
        yield "hello", "həloʊ", np.ones(1200, dtype=np.float32) * 0.01
        yield " world", "wɜːld", np.ones(1200, dtype=np.float32) * 0.01


def test_kokoro_speak_returns_wav_and_voice_identity():
    backend = KokoroBackend(pipeline=FakePipeline(), voice="af_heart")
    audio, mime, engine = backend.speak(text="Hello world.")
    assert audio[:4] == b"RIFF"
    assert mime == "audio/wav"
    assert engine == "kokoro"


def test_kokoro_does_not_claim_to_clone_reference_voices():
    backend = KokoroBackend(pipeline=FakePipeline())
    try:
        backend.create_voice(voice_id="voice-1", name="test", profile_id=None, audio=b"sample", filename="sample.wav")
    except RuntimeError as exc:
        assert "does not clone" in str(exc).lower()
    else:
        raise AssertionError("Kokoro must not pretend to clone a reference voice")
