"""Word-run gate (cycle 826): pure-function checks plus the retry wiring, no model call."""
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent))
import whisper_stt  # noqa: E402
from whisper_stt import _has_word_run  # noqa: E402


def test_rejects_seen_loop():
    assert _has_word_run("and you you you you you")
    assert _has_word_run("You. You. You. You. You.")


def test_keeps_real_speech():
    for t in ["What is the weather like in Lagos?", "And so am I, fellow Americans!", "no no no no",
              "very very very very very good idea, I think we should go now and see them",
              "Thank you.", "It's a pleasure."]:
        assert not _has_word_run(t), t


def test_opt_out_and_threshold(monkeypatch):
    monkeypatch.setenv("VS_WHISPER_REPEAT_RUN", "0")
    assert not _has_word_run("and you you you you you")
    monkeypatch.setenv("VS_WHISPER_REPEAT_RUN", "4")
    assert _has_word_run("no no no no")


class _Model:
    def __init__(self):
        self.calls = []

    def transcribe(self, audio, **kw):
        self.calls.append(kw)
        if len(self.calls) == 1:
            return [SimpleNamespace(text=" and you you you you you", no_speech_prob=0.05, avg_logprob=-0.3, compression_ratio=1.4)], None
        return [SimpleNamespace(text=" What is the weather like in Lagos?", no_speech_prob=0.05, avg_logprob=-0.3, compression_ratio=1.1)], None


def test_word_run_triggers_retry(monkeypatch):
    import numpy as np
    m = _Model()
    monkeypatch.setattr(whisper_stt, "load_model", lambda name: m)
    stt = whisper_stt.__dict__[[k for k, v in whisper_stt.__dict__.items() if isinstance(v, type) and hasattr(v, "_transcribe")][0]]
    obj = stt.__new__(stt)
    for k, v in dict(min_audio_rms=None, temperature=0.0, max_compression_ratio=2.4, max_no_speech_prob=None,
                     min_avg_logprob=None, logprob_min_no_speech=None, chunk_auto=False, chunk_s=None,
                     model_name="base.en", repetition_retries=0, filtered_segments=0).items():
        setattr(obj, k, v)
    text = obj._transcribe(np.full(16000, 0.1, dtype=np.float32))
    assert text == "What is the weather like in Lagos?"
    assert obj.repetition_retries == 1 and obj.word_run_segments == 1
    assert m.calls[1]["temperature"] == 0.2
