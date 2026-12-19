"""Unit tests for FasterWhisperSTT hallucination & silence guard (no model weights loaded)."""
from types import SimpleNamespace
import os
import sys
from pathlib import Path
from unittest.mock import patch
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from whisper_stt import FasterWhisperSTT  # noqa: E402


def test_filter_segments_drops_high_no_speech_and_low_logprob():
    stt = FasterWhisperSTT(max_no_speech_prob=0.6, min_avg_logprob=-1.0)
    segs = [
        SimpleNamespace(text=" Thank you.", no_speech_prob=0.52, avg_logprob=-1.26),
        SimpleNamespace(text=" What is the weather like in Lagos?", no_speech_prob=0.32, avg_logprob=-0.61),
        SimpleNamespace(text=" Thanks for watching.", no_speech_prob=0.78, avg_logprob=-0.40),
    ]
    out = stt._filter_segments(segs)
    assert out == "What is the weather like in Lagos?"
    assert stt.filtered_segments == 2


def test_filter_segments_default_unset_preserves_all():
    env_backup = {k: os.environ.pop(k, None) for k in ("VS_WHISPER_MAX_NO_SPEECH", "VS_WHISPER_MIN_LOGPROB", "VS_WHISPER_MIN_RMS")}
    try:
        stt = FasterWhisperSTT()
        assert stt.max_no_speech_prob is None
        assert stt.min_avg_logprob is None
        assert stt.min_audio_rms is None
        segs = [SimpleNamespace(text=" Thank you.", no_speech_prob=0.95, avg_logprob=-2.5)]
        assert stt._filter_segments(segs) == "Thank you."
        assert stt.filtered_segments == 0
    finally:
        for k, v in env_backup.items():
            if v is not None:
                os.environ[k] = v


def test_env_vars_and_min_audio_rms_short_circuit():
    with patch.dict(os.environ, {
        "VS_WHISPER_MAX_NO_SPEECH": "0.6",
        "VS_WHISPER_MIN_LOGPROB": "-1.0",
        "VS_WHISPER_MIN_RMS": "0.01",
    }, clear=False):
        stt = FasterWhisperSTT()
        assert stt.max_no_speech_prob == 0.6
        assert stt.min_avg_logprob == -1.0
        assert stt.min_audio_rms == 0.01
        quiet = np.full(1600, 0.001, dtype=np.float32)
        with patch("whisper_stt.load_model", side_effect=AssertionError("should not load model on silence")):
            assert stt._transcribe(quiet) == ""
        assert stt.filtered_silence_calls == 1
