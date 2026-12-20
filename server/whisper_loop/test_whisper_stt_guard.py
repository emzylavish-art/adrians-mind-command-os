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


def test_faster_whisper_stt_preserves_bargein_audio_across_interruption_frame():
    """Verify InterruptionFrame (e.g. dt_fast) mid-utterance does not drop buffered barge-in audio."""
    import asyncio
    from pipecat.frames.frames import (
        InputAudioRawFrame,
        InterruptionFrame,
        TranscriptionFrame,
        VADUserStoppedSpeakingFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection

    async def _run():
        stt = FasterWhisperSTT()
        pushed = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        stt.push_frame = _capture  # type: ignore[method-assign]
        chunk1 = (np.ones(320, dtype=np.int16) * 2000).tobytes()
        chunk2 = (np.ones(320, dtype=np.int16) * 3000).tobytes()

        # Pre-barge-in audio arrives, then dt_fast InterruptionFrame, then rest of utterance, then VAD stop
        await stt.process_frame(InputAudioRawFrame(audio=chunk1, sample_rate=16000, num_channels=1), FrameDirection.DOWNSTREAM)
        inter = InterruptionFrame()
        inter.metadata["source"] = "acoustic"
        inter.metadata["trigger"] = "dt_fast"
        await stt.process_frame(inter, FrameDirection.DOWNSTREAM)
        await stt.process_frame(InputAudioRawFrame(audio=chunk2, sample_rate=16000, num_channels=1), FrameDirection.DOWNSTREAM)

        seen_samples = []

        def _fake_transcribe(audio: np.ndarray) -> str:
            seen_samples.append(len(audio))
            return "What is the weather like in Lagos?"

        with patch.object(stt, "_transcribe", side_effect=_fake_transcribe):
            await stt.process_frame(VADUserStoppedSpeakingFrame(), FrameDirection.DOWNSTREAM)

        assert seen_samples == [640], f"expected full 640-sample utterance, got {seen_samples}"
        tx = [f for f in pushed if isinstance(f, TranscriptionFrame)]
        assert len(tx) == 1 and tx[0].text == "What is the weather like in Lagos?"

    asyncio.run(_run())


def test_filter_segments_joint_logprob_no_speech_preserves_degraded_3g_speech():
    """Low no_speech_prob degraded 8 kHz 3G speech is kept while reverb hallucinations and extreme gibberish drop."""
    stt = FasterWhisperSTT(
        max_no_speech_prob=0.6,
        min_avg_logprob=-1.0,
        logprob_min_no_speech=0.35,
    )
    segs = [
        SimpleNamespace(text=" Hello my fellow man.", no_speech_prob=0.17, avg_logprob=-1.321),
        SimpleNamespace(text=" Thank you.", no_speech_prob=0.52, avg_logprob=-1.26),
        SimpleNamespace(text=" Thanks for watching.", no_speech_prob=0.78, avg_logprob=-0.40),
        SimpleNamespace(text=" gibberish", no_speech_prob=0.12, avg_logprob=-2.10),
    ]
    out = stt._filter_segments(segs)
    assert out == "Hello my fellow man."
    assert stt.filtered_segments == 3
