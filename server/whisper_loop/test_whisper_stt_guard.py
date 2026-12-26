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
        from pipecat.clocks.system_clock import SystemClock
        from pipecat.processors.frame_processor import FrameProcessorSetup
        from pipecat.utils.asyncio.task_manager import TaskManager

        stt = FasterWhisperSTT()
        await stt.setup(FrameProcessorSetup(clock=SystemClock(), task_manager=TaskManager(), pipeline_worker=None))  # type: ignore[arg-type]
        try:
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
        finally:
            await stt.cleanup()

    asyncio.run(_run())


def test_filter_segments_joint_logprob_no_speech_preserves_degraded_3g_speech():
    """Degraded 8 kHz 3G speech (including heavy-UL-drop nsp~0.37, alp~-1.03) is kept while reverb hallucinations and extreme gibberish drop."""
    stt = FasterWhisperSTT(
        max_no_speech_prob=0.6,
        min_avg_logprob=-1.0,
        logprob_min_no_speech=0.45,
    )
    segs = [
        SimpleNamespace(text=" Hello my fellow man.", no_speech_prob=0.17, avg_logprob=-1.321),
        SimpleNamespace(text=" And so my fellow Americans.", no_speech_prob=0.372, avg_logprob=-1.03),
        SimpleNamespace(text=" Thank you.", no_speech_prob=0.52, avg_logprob=-1.26),
        SimpleNamespace(text=" Thanks for watching.", no_speech_prob=0.78, avg_logprob=-0.40),
        SimpleNamespace(text=" I think it's not", no_speech_prob=0.414, avg_logprob=-1.915),
        SimpleNamespace(text=" gibberish", no_speech_prob=0.12, avg_logprob=-2.10),
    ]
    out = stt._filter_segments(segs)
    assert out == "Hello my fellow man. And so my fellow Americans."
    assert stt.filtered_segments == 4


def test_trim_lead_silence_drops_gated_echo_and_preserves_preroll():
    """trim_lead_silence drops multi-second leading silence (keeping 500 ms pre-roll) without clipping quiet buffers."""
    import asyncio
    from pipecat.frames.frames import (
        InputAudioRawFrame,
        TranscriptionFrame,
        VADUserStoppedSpeakingFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection

    async def _run():
        stt = FasterWhisperSTT(trim_lead_silence=True)
        pushed = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        stt.push_frame = _capture  # type: ignore[method-assign]
        # 4.0 s of gated-echo zeros + 0.5 s of active speech at 16 kHz
        zeros_4s = b"\x00\x00" * (16000 * 4)
        speech_05s = (np.ones(8000, dtype=np.int16) * 2500).tobytes()
        await stt.process_frame(InputAudioRawFrame(audio=zeros_4s, sample_rate=16000, num_channels=1), FrameDirection.DOWNSTREAM)
        await stt.process_frame(InputAudioRawFrame(audio=speech_05s, sample_rate=16000, num_channels=1), FrameDirection.DOWNSTREAM)

        seen_samples = []

        def _fake_transcribe(audio: np.ndarray) -> str:
            seen_samples.append(len(audio))
            return "Hello Lagos."

        with patch.object(stt, "_transcribe", side_effect=_fake_transcribe):
            await stt.process_frame(VADUserStoppedSpeakingFrame(), FrameDirection.DOWNSTREAM)

        # Expect 0.5 s pre-roll (8000) + 0.5 s speech (8000) = 16000 samples
        assert seen_samples == [16000], f"expected 16000 samples (500ms pre-roll + 500ms speech), got {seen_samples}"
        assert stt.lead_trimmed_ms == 3500.0
        assert stt.last_split is not None
        assert stt.last_split["tail_audio_ms"] == 4500.0
        assert stt.last_split["tail_audio_used_ms"] == 1000.0
        tx = [f for f in pushed if isinstance(f, TranscriptionFrame)]
        assert len(tx) == 1 and tx[0].text == "Hello Lagos."

        # All-quiet buffer (RMS 50 < 200) is NOT trimmed
        quiet_1s = (np.ones(16000, dtype=np.int16) * 50).tobytes()
        assert len(stt._trim_lead_silence(quiet_1s)) == len(quiet_1s)

    asyncio.run(_run())


def test_trim_lead_silence_bounds_long_idle_buffer():
    """Long idle/playback silence (>10 s) is compacted in-place without dropping subsequent speech."""
    import asyncio
    from pipecat.frames.frames import (
        InputAudioRawFrame,
        TranscriptionFrame,
        VADUserStoppedSpeakingFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection

    async def _run():
        stt = FasterWhisperSTT(trim_lead_silence=True)
        pushed = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        stt.push_frame = _capture  # type: ignore[method-assign]
        chunk_1s_zero = b"\x00\x00" * 16000
        for _ in range(12):
            await stt.process_frame(InputAudioRawFrame(audio=chunk_1s_zero, sample_rate=16000, num_channels=1), FrameDirection.DOWNSTREAM)
        # Buffer must have been compacted well below 10 s
        assert len(stt._buf) <= 16000 * 2 * 3

        speech_04s = (np.ones(6400, dtype=np.int16) * 3000).tobytes()
        await stt.process_frame(InputAudioRawFrame(audio=speech_04s, sample_rate=16000, num_channels=1), FrameDirection.DOWNSTREAM)

        seen_samples = []

        def _fake_transcribe(audio: np.ndarray) -> str:
            seen_samples.append(len(audio))
            return "Still here."

        with patch.object(stt, "_transcribe", side_effect=_fake_transcribe):
            await stt.process_frame(VADUserStoppedSpeakingFrame(), FrameDirection.DOWNSTREAM)

        # 500 ms pre-roll (8000) + 400 ms speech (6400) = 14400 samples
        assert seen_samples == [14400], f"expected 14400 samples, got {seen_samples}"
        assert stt.lead_trimmed_ms >= 11000.0
        tx = [f for f in pushed if isinstance(f, TranscriptionFrame)]
        assert len(tx) == 1 and tx[0].text == "Still here."

    asyncio.run(_run())

def test_filter_segments_drops_high_compression_ratio_repetition_loop():
    """High compression_ratio segments (Whisper repetition loops) are dropped while normal speech passes."""
    stt = FasterWhisperSTT(max_compression_ratio=2.4)
    segs = [
        SimpleNamespace(text=" Thank you. Thank you. Thank you. Thank you. Thank you. Thank you.", no_speech_prob=0.1, avg_logprob=-0.4, compression_ratio=2.95),
        SimpleNamespace(text=" And so my fellow Americans.", no_speech_prob=0.08, avg_logprob=-0.65, compression_ratio=0.77),
    ]
    out = stt._filter_segments(segs)
    assert out == "And so my fellow Americans."
    assert stt.filtered_segments == 1


def test_whisper_temperature_forwarded_when_set():
    """VS_WHISPER_TEMPERATURE=0 forwards temperature=0.0 (greedy single pass); unset omits temperature."""
    captured: list[dict] = []

    class _FakeModel:
        def transcribe(self, audio, **kwargs):
            captured.append(kwargs)
            return ([SimpleNamespace(text=" Hello.", no_speech_prob=0.05, avg_logprob=-0.5, compression_ratio=0.8)], None)

    audio = np.ones(1600, dtype=np.float32) * 0.1
    with patch("whisper_stt.load_model", return_value=_FakeModel()):
        with patch.dict(os.environ, {"VS_WHISPER_TEMPERATURE": "0"}, clear=False):
            stt = FasterWhisperSTT()
            assert stt.temperature == 0.0
            assert stt._transcribe(audio) == "Hello."
            assert captured[-1]["temperature"] == 0.0

        env_backup = os.environ.pop("VS_WHISPER_TEMPERATURE", None)
        try:
            stt2 = FasterWhisperSTT()
            assert stt2.temperature is None
            assert stt2._transcribe(audio) == "Hello."
            assert "temperature" not in captured[-1]
        finally:
            if env_backup is not None:
                os.environ["VS_WHISPER_TEMPERATURE"] = env_backup

def test_whisper_greedy_repetition_loop_recovers_real_speech():
    """Real speech (low no_speech_prob) dropped by greedy temp=0 repetition loop retries once."""
    captured: list[dict] = []

    class _FakeModel:
        def transcribe(self, audio, **kwargs):
            captured.append(kwargs)
            if kwargs.get("temperature") == 0.0:
                return ([
                    SimpleNamespace(text=" And so my...", no_speech_prob=0.0085, avg_logprob=-0.67, compression_ratio=4.96),
                    SimpleNamespace(text=" ...I...", no_speech_prob=0.0085, avg_logprob=-0.67, compression_ratio=4.96),
                ], None)
            return ([
                SimpleNamespace(text=" And so my fellow Americans.", no_speech_prob=0.02, avg_logprob=-0.55, compression_ratio=0.77),
            ], None)

    audio = np.ones(1600, dtype=np.float32) * 0.1
    with patch("whisper_stt.load_model", return_value=_FakeModel()):
        stt = FasterWhisperSTT(
            max_no_speech_prob=0.6,
            min_avg_logprob=-1.0,
            logprob_min_no_speech=0.45,
            max_compression_ratio=2.4,
            temperature=0.0,
        )
        out = stt._transcribe(audio)
        assert out == "And so my fellow Americans."
        assert stt.repetition_retries == 1
        assert len(captured) == 2
        assert captured[0]["temperature"] == 0.0
        assert captured[1]["temperature"] == 0.2
        assert captured[1]["repetition_penalty"] == 1.1


def test_whisper_greedy_repetition_loop_skips_high_no_speech_silence():
    """High-no_speech_prob silence/reverb repetition loops do NOT trigger a retry."""
    captured: list[dict] = []

    class _FakeModel:
        def transcribe(self, audio, **kwargs):
            captured.append(kwargs)
            return ([
                SimpleNamespace(text=" Thank you. Thank you. Thank you.", no_speech_prob=0.75, avg_logprob=-0.8, compression_ratio=3.1),
            ], None)

    audio = np.ones(1600, dtype=np.float32) * 0.1
    with patch("whisper_stt.load_model", return_value=_FakeModel()):
        stt = FasterWhisperSTT(
            max_no_speech_prob=0.6,
            min_avg_logprob=-1.0,
            logprob_min_no_speech=0.45,
            max_compression_ratio=2.4,
            temperature=0.0,
        )
        out = stt._transcribe(audio)
        assert out == ""
        assert stt.repetition_retries == 0
        assert len(captured) == 1


def test_faster_whisper_stt_drops_superseded_inflight_turn_on_vad_resume():
    """If VADUserStartedSpeakingFrame arrives while Turn-1 STT is still in-flight,
    Turn-1's late TranscriptionFrame and stale VADUserStoppedSpeakingFrame must be dropped
    so Turn 2 is never corrupted or talked over."""
    import asyncio
    import threading
    from pipecat.frames.frames import (
        InputAudioRawFrame,
        TranscriptionFrame,
        VADUserStartedSpeakingFrame,
        VADUserStoppedSpeakingFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection

    async def _run():
        stt = FasterWhisperSTT()
        pushed = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        stt.push_frame = _capture  # type: ignore[method-assign]
        t1_entered = threading.Event()
        t1_release = threading.Event()
        call_n = {"n": 0}

        def _fake_transcribe(audio: np.ndarray) -> str:
            call_n["n"] += 1
            if call_n["n"] == 1:
                t1_entered.set()
                t1_release.wait(timeout=5.0)
                return "stale turn one"
            return "clean turn two"

        chunk = (np.ones(320, dtype=np.int16) * 2000).tobytes()
        with patch.object(stt, "_transcribe", side_effect=_fake_transcribe):
            await stt.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
            await stt.process_frame(InputAudioRawFrame(audio=chunk, sample_rate=16000, num_channels=1), FrameDirection.DOWNSTREAM)
            stop_task = asyncio.create_task(
                stt.process_frame(VADUserStoppedSpeakingFrame(), FrameDirection.DOWNSTREAM)
            )
            await asyncio.to_thread(t1_entered.wait, 5.0)
            # User resumes speaking (SystemFrame) while Turn-1 STT is still running
            await stt.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
            t1_release.set()
            await stop_task

            assert stt.superseded_turns == 1
            assert [f for f in pushed if isinstance(f, TranscriptionFrame)] == []
            assert [f for f in pushed if isinstance(f, VADUserStoppedSpeakingFrame)] == []

            # Turn 2 completes cleanly
            await stt.process_frame(InputAudioRawFrame(audio=chunk, sample_rate=16000, num_channels=1), FrameDirection.DOWNSTREAM)
            await stt.process_frame(VADUserStoppedSpeakingFrame(), FrameDirection.DOWNSTREAM)

        tx = [f for f in pushed if isinstance(f, TranscriptionFrame)]
        assert len(tx) == 1 and tx[0].text == "clean turn two"
        assert stt.transcripts == ["clean turn two"]
        assert len([f for f in pushed if isinstance(f, VADUserStoppedSpeakingFrame)]) == 1

    asyncio.run(_run())


def test_faster_whisper_stt_drops_superseded_inflight_turn_on_disconnect_reset():
    """If a client disconnects while Turn-1 STT is still in-flight, Turn-1's late
    TranscriptionFrame must not leak downstream after disconnect."""
    import asyncio
    import threading
    from pipecat.frames.frames import (
        InputAudioRawFrame,
        InterruptionFrame,
        TranscriptionFrame,
        VADUserStartedSpeakingFrame,
        VADUserStoppedSpeakingFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection

    async def _run():
        stt = FasterWhisperSTT()
        pushed = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        stt.push_frame = _capture  # type: ignore[method-assign]
        t1_entered = threading.Event()
        t1_release = threading.Event()

        def _fake_transcribe(audio: np.ndarray) -> str:
            t1_entered.set()
            t1_release.wait(timeout=5.0)
            return "abandoned turn"

        from pipecat.clocks.system_clock import SystemClock
        from pipecat.processors.frame_processor import FrameProcessorSetup
        from pipecat.utils.asyncio.task_manager import TaskManager

        await stt.setup(FrameProcessorSetup(clock=SystemClock(), task_manager=TaskManager(), pipeline_worker=None))  # type: ignore[arg-type]
        try:
            chunk = (np.ones(320, dtype=np.int16) * 2000).tobytes()
            with patch.object(stt, "_transcribe", side_effect=_fake_transcribe):
                await stt.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
                await stt.process_frame(InputAudioRawFrame(audio=chunk, sample_rate=16000, num_channels=1), FrameDirection.DOWNSTREAM)
                stop_task = asyncio.create_task(
                    stt.process_frame(VADUserStoppedSpeakingFrame(), FrameDirection.DOWNSTREAM)
                )
                await asyncio.to_thread(t1_entered.wait, 5.0)
                disc = InterruptionFrame()
                disc.metadata["source"] = "disconnect"
                await stt.process_frame(disc, FrameDirection.DOWNSTREAM)
                t1_release.set()
                await stop_task

            assert stt.superseded_turns == 1
            assert [f for f in pushed if isinstance(f, TranscriptionFrame)] == []
            assert [f for f in pushed if isinstance(f, VADUserStoppedSpeakingFrame)] == []
        finally:
            await stt.cleanup()

    asyncio.run(_run())


def test_faster_whisper_stt_stamps_stop_frame_id_on_transcription():
    """TranscriptionFrame must carry vs_turn_src_id = triggering VADUserStoppedSpeakingFrame.id
    so LocalLLM/PiperTTS can reject it if VADUserStartedSpeakingFrame arrived while STT was running."""
    import asyncio
    from pipecat.frames.frames import (
        InputAudioRawFrame,
        TranscriptionFrame,
        VADUserStoppedSpeakingFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection
    from whisper_stt import TURN_SRC_KEY

    async def _run():
        stt = FasterWhisperSTT()
        pushed = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        stt.push_frame = _capture  # type: ignore[method-assign]
        speech = (np.ones(8000, dtype=np.int16) * 2000).tobytes()
        await stt.process_frame(InputAudioRawFrame(audio=speech, sample_rate=16000, num_channels=1), FrameDirection.DOWNSTREAM)
        stop_frame = VADUserStoppedSpeakingFrame()
        with patch.object(stt, "_transcribe", return_value="hello world"):
            await stt.process_frame(stop_frame, FrameDirection.DOWNSTREAM)

        tfs = [f for f in pushed if isinstance(f, TranscriptionFrame)]
        assert len(tfs) == 1
        assert tfs[0].metadata.get(TURN_SRC_KEY) == stop_frame.id
        assert tfs[0].id > stop_frame.id

    asyncio.run(_run())


def test_env_and_constructor_hardening_whitespace_nan_and_zero():
    from whisper_stt import stt_threads

    with patch.dict(os.environ, {
        "VS_WHISPER_THREADS": " 2 ",
        "VS_WHISPER_MODEL": "   ",
        "VS_WHISPER_CHUNK": "0",
        "VS_WHISPER_SPEC_MS": "nan",
        "VS_WHISPER_MIN_RMS": "inf",
        "VS_WHISPER_MAX_NO_SPEECH": "nan",
    }, clear=False):
        assert stt_threads() == 2
        stt = FasterWhisperSTT(
            pause_ms=float("nan"),
            silence_rms=-10.0,
            min_prefix_voiced_ms=float("inf"),
        )
        assert stt.model_name == "tiny.en"
        assert stt.chunk_auto is False
        assert stt.chunk_s is None
        assert stt.spec_ms is None
        assert stt.min_audio_rms is None
        assert stt.max_no_speech_prob is None
        assert stt.pause_ms == 300.0
        assert stt.silence_rms == 0.0
        assert stt.min_prefix_voiced_ms == 160.0


def test_to_16k_and_pcm_helpers_handle_odd_empty_and_bad_rate():
    from whisper_stt import to_16k

    assert len(to_16k(b"", 16000)) == 0
    assert len(to_16k(b"\x01", 16000)) == 0
    assert len(to_16k(b"\x00\x10\xff", 16000)) == 1
    assert len(to_16k(b"\x00\x10", 0)) == 0
    assert len(to_16k(b"\x00\x10", -8000)) == 0
    up = to_16k(b"\x00\x10", 8000)
    assert len(up) == 2 and np.all(np.isfinite(up))

    stt = FasterWhisperSTT(min_audio_rms=0.05)
    assert stt._lead_silence_bytes(b"\x01") == 0
    assert stt._trim_lead_silence(b"\x01") == b"\x01"
    assert stt._has_speech(b"\x01\x02\x03") is False
    stt._track_pause(b"\x01")

    with patch("whisper_stt.load_model", side_effect=AssertionError("should not load model on empty")):
        assert stt._transcribe(np.zeros(0, dtype=np.float32)) == ""
    assert stt.filtered_silence_calls == 1

    # NaN-only audio becomes zeros after nan_to_num and trips min_audio_rms short-circuit
    with patch("whisper_stt.load_model", side_effect=AssertionError("should not load model on NaN silence")):
        assert stt._transcribe(np.array([np.nan, np.nan], dtype=np.float32)) == ""
    assert stt.filtered_silence_calls == 2


def test_process_frame_guards_odd_pcm_and_invalid_sample_rate():
    import asyncio
    from pipecat.frames.frames import (
        InputAudioRawFrame,
        TranscriptionFrame,
        VADUserStoppedSpeakingFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection

    async def _run():
        stt = FasterWhisperSTT(prefix=True)
        pushed = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        stt.push_frame = _capture  # type: ignore[method-assign]
        # 1-byte chunk + invalid rate=0 is ignored cleanly without poisoning _rate
        await stt.process_frame(InputAudioRawFrame(audio=b"\xff", sample_rate=0, num_channels=1), FrameDirection.DOWNSTREAM)
        assert stt._rate == 16000
        assert len(stt._buf) == 0

        # Odd-byte speech chunk + negative rate trims trailing byte and keeps _rate=16000
        speech = (np.ones(320, dtype=np.int16) * 2000).tobytes() + b"\xab"
        await stt.process_frame(InputAudioRawFrame(audio=speech, sample_rate=-1, num_channels=1), FrameDirection.DOWNSTREAM)
        assert stt._rate == 16000
        assert len(stt._buf) == 640

        with patch.object(stt, "_transcribe", return_value="clean speech"):
            await stt.process_frame(VADUserStoppedSpeakingFrame(), FrameDirection.DOWNSTREAM)
        tfs = [f for f in pushed if isinstance(f, TranscriptionFrame)]
        assert len(tfs) == 1 and tfs[0].text == "clean speech"
        assert stt.last_latency_ms is not None and stt.last_latency_ms >= 0.0

    asyncio.run(_run())


def test_bool_and_fractional_sample_rate_and_whitespace_env_flags(monkeypatch):
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection
    monkeypatch.setenv("VS_WHISPER_PREFIX", " 1 ")
    monkeypatch.setenv("VS_WHISPER_TRIM_TAIL", " 1 ")
    monkeypatch.setenv("VS_WHISPER_TRIM_LEAD", " 1 ")
    monkeypatch.setenv("VS_WHISPER_SPEC_PROMOTE", " 1 ")

    stt = FasterWhisperSTT(
        pause_ms=True,  # type: ignore[arg-type]
        silence_rms=False,  # type: ignore[arg-type]
        min_prefix_voiced_ms=True,  # type: ignore[arg-type]
        max_no_speech_prob=True,  # type: ignore[arg-type]
        temperature=False,  # type: ignore[arg-type]
    )
    assert stt.prefix is True
    assert stt.trim_tail is True
    assert stt.trim_lead_silence is True
    assert stt.spec_promote is True
    assert stt.pause_ms == 300.0
    assert stt.silence_rms == 400.0
    assert stt.min_prefix_voiced_ms == 160.0
    assert stt.max_no_speech_prob is None
    assert stt.temperature is None

    async def _run():
        # bool and fractional 0 < rate < 1 must NOT overwrite _rate (would set 1 or 0 -> ZeroDivisionError)
        f_bool = InputAudioRawFrame(audio=b"\x00\x00" * 16, sample_rate=16000, num_channels=1)
        f_bool.sample_rate = True  # type: ignore[assignment]
        await stt.process_frame(f_bool, FrameDirection.DOWNSTREAM)
        assert stt._rate == 16000

        f_frac = InputAudioRawFrame(audio=b"\x00\x00" * 16, sample_rate=16000, num_channels=1)
        f_frac.sample_rate = 0.5  # type: ignore[assignment]
        await stt.process_frame(f_frac, FrameDirection.DOWNSTREAM)
        assert stt._rate == 16000

    asyncio.run(_run())


def test_cycle556_whisper_stt_overflow_np_bool_rate_bounds_unicode_and_memoryview(monkeypatch):
    import array
    import asyncio
    from types import SimpleNamespace
    import numpy as np
    import whisper_stt
    from pipecat.frames.frames import InputAudioRawFrame, InterruptionFrame
    from pipecat.processors.frame_processor import FrameDirection

    huge = 10**400

    # _finite_float and _parse_opt_float reject np.bool_ and huge-int OverflowError
    assert whisper_stt._finite_float(np.bool_(True), 300.0) == 300.0
    assert whisper_stt._finite_float(huge, 300.0) == 300.0
    assert FasterWhisperSTT._parse_opt_float(np.bool_(True), "VS_WHISPER_TEMPERATURE") is None
    assert FasterWhisperSTT._parse_opt_float(huge, "VS_WHISPER_TEMPERATURE") is None

    # Unicode superscript digits in env vars must not crash int(), and upper bounds apply
    monkeypatch.setenv("VS_WHISPER_THREADS", "\u00b2")
    assert whisper_stt.stt_threads() >= 1
    monkeypatch.setenv("VS_WHISPER_THREADS", "999")
    assert whisper_stt.stt_threads() == whisper_stt._MAX_WHISPER_THREADS

    monkeypatch.setenv("VS_WHISPER_CHUNK", "\u00b2")
    stt_u = FasterWhisperSTT(model=123)  # type: ignore[arg-type]
    assert stt_u.chunk_s is None
    assert stt_u.model_name == "tiny.en"

    monkeypatch.setenv("VS_WHISPER_CHUNK", "999")
    stt_c = FasterWhisperSTT()
    assert stt_c.chunk_s == whisper_stt._MAX_CHUNK_S

    # to_16k must reject bool/np.bool_, huge int, and out-of-range sample rates (no OOM)
    pcm = (b"\x00\x10" * 32)
    assert len(whisper_stt.to_16k(pcm, True)) == 0
    assert len(whisper_stt.to_16k(pcm, np.bool_(True))) == 0
    assert len(whisper_stt.to_16k(pcm, 1e-6)) == 0
    assert len(whisper_stt.to_16k(pcm, huge)) == 0
    assert len(whisper_stt.to_16k(pcm, 5_000_000)) == 0

    # Typed int16 memoryview must convert all bytes intact without dropping the last sample
    arr = array.array("h", [1000, -1000, 2000])
    mv = memoryview(arr)
    assert whisper_stt._pcm16_bytes(mv) == arr.tobytes()
    assert len(whisper_stt._pcm16_f32(mv)) == 3

    # _filter_segments and _has_speech_repetition_loop handle bool, str, NaN, and huge ints
    stt_g = FasterWhisperSTT(
        max_no_speech_prob=0.5,
        min_avg_logprob=-1.0,
        max_compression_ratio=2.0,
    )
    bad_segs = [
        SimpleNamespace(text="ok", no_speech_prob=True, avg_logprob=np.bool_(False), compression_ratio=huge),
        SimpleNamespace(text="also ok", no_speech_prob="bad", avg_logprob=float("nan"), compression_ratio="bad"),
    ]
    assert stt_g._filter_segments(bad_segs) == "ok also ok"
    assert stt_g._has_speech_repetition_loop(bad_segs) is False

    async def _run():
        stt = FasterWhisperSTT()
        # Non-dict truthy metadata on InterruptionFrame must not raise AttributeError
        f_int = InterruptionFrame()
        f_int.metadata = ["bad-meta"]  # type: ignore[assignment]
        await stt.process_frame(f_int, FrameDirection.DOWNSTREAM)

        # Out-of-range / huge / np.bool_ sample_rate must not overwrite _rate
        for bad_rate in (np.bool_(True), 50, 5_000_000, huge):
            f = InputAudioRawFrame(audio=b"\x00\x00" * 4, sample_rate=16000, num_channels=1)
            f.sample_rate = bad_rate  # type: ignore[assignment]
            await stt.process_frame(f, FrameDirection.DOWNSTREAM)
            assert stt._rate == 16000

        # Non-bytes audio must be ignored safely; typed memoryview must append full bytes
        f_bad_audio = InputAudioRawFrame(audio=b"\x00\x00", sample_rate=16000, num_channels=1)
        f_bad_audio.audio = None  # type: ignore[assignment]
        before = len(stt._buf)
        await stt.process_frame(f_bad_audio, FrameDirection.DOWNSTREAM)
        assert len(stt._buf) == before

        f_mv = InputAudioRawFrame(audio=b"\x00\x00", sample_rate=16000, num_channels=1)
        f_mv.audio = mv  # type: ignore[assignment]
        await stt.process_frame(f_mv, FrameDirection.DOWNSTREAM)
        assert len(stt._buf) == before + len(arr.tobytes())

    asyncio.run(_run())

def test_cycle568_whisper_stt_released_memoryview_and_warmup_clock_clamp(monkeypatch):
    import time
    import whisper_stt

    rel_mv = memoryview(bytearray(b"\x01\x02\x03\x04"))
    rel_mv.release()
    assert whisper_stt._pcm16_bytes(rel_mv) == b""

    class _DummyModel:
        def transcribe(self, *args, **kwargs):
            return ([], None)

    ticks = iter([100.0, 99.5])
    monkeypatch.setattr(whisper_stt, "load_model", lambda name="tiny.en": _DummyModel())
    monkeypatch.setattr(time, "perf_counter", lambda: next(ticks))
    assert whisper_stt.warmup_model("tiny.en") == 0.0



def test_cycle584_whisper_stt_cancel_buffer_cap_and_stale_prune():
    import asyncio
    from pipecat.frames.frames import CancelFrame, InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection
    import whisper_stt
    from whisper_stt import FasterWhisperSTT

    assert hasattr(whisper_stt, "_CACHE_LOCK")

    async def _run():
        stt = FasterWhisperSTT(max_buffer_s=1.0, trim_lead_silence=False)
        pushed = []

        async def capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        stt.push_frame = capture

        # Buffer cap keeps _buf <= max_buffer_s (1.0 s @ 16 kHz = 32000 bytes)
        chunk = b"\x01\x00" * 10000  # 20000 bytes each
        for _ in range(3):
            await stt.process_frame(
                InputAudioRawFrame(audio=chunk, sample_rate=16000, num_channels=1),
                FrameDirection.DOWNSTREAM,
            )
        assert len(stt._buf) == 32000
        assert stt.buffer_trims >= 1

        # Completed stale tasks are pruned on _retire and reset
        done_task = asyncio.create_task(asyncio.sleep(0))
        await done_task
        stt._stale.append(done_task)
        gen_before = stt._turn_gen

        # CancelFrame resets buffer, bumps _turn_gen, prunes done _stale, and forwards frame
        await stt.process_frame(CancelFrame(), FrameDirection.DOWNSTREAM)
        assert len(stt._buf) == 0
        assert stt._turn_gen == gen_before + 1
        assert stt._stale == []
        assert any(isinstance(f, CancelFrame) for f in pushed)

    asyncio.run(_run())

def test_cycle612_whisper_stt_retires_stale_jobs_on_turn_start_rate_switch_and_reset():
    import asyncio
    from pipecat.frames.frames import (
        CancelFrame,
        InputAudioRawFrame,
        VADUserStartedSpeakingFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection
    from whisper_stt import FasterWhisperSTT

    async def _run():
        stt = FasterWhisperSTT(trim_lead_silence=False)
        pushed = []

        async def capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        stt.push_frame = capture

        # Seed stale prefix/spec jobs and committed offset from an aborted prior turn
        stt._buf.extend(b"\x01\x00" * 1600)  # 3200 bytes
        stt._commit = 1600
        j1 = asyncio.create_task(asyncio.sleep(0, result="stale prefix"))
        j2 = asyncio.create_task(asyncio.sleep(0, result="stale spec"))
        stt._jobs.append(j1)
        stt._spec = (1600, 3200, j2)

        await stt.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
        assert stt._jobs == []
        assert stt._spec is None
        assert stt._commit == 0
        assert len(stt._buf) == 1600  # committed prefix dropped, uncommitted preroll kept
        assert stt._vad_seen is True

        # Sample-rate switch mid-buffer drops incompatible prior-rate audio and jobs
        j3 = asyncio.create_task(asyncio.sleep(0, result="old rate"))
        stt._jobs.append(j3)
        await stt.process_frame(
            InputAudioRawFrame(audio=b"\x02\x00" * 160, sample_rate=8000, num_channels=1),
            FrameDirection.DOWNSTREAM,
        )
        assert stt._rate == 8000
        assert stt._jobs == []
        assert len(stt._buf) == 320  # only the new 8 kHz frame

        # CancelFrame / reset clears buffer & speech state while preserving _vad_seen topology flag
        await stt.process_frame(CancelFrame(), FrameDirection.DOWNSTREAM)
        assert stt._in_speech is False
        assert stt._vad_seen is True
        assert len(stt._buf) == 0

        await asyncio.gather(j1, j2, j3)

    asyncio.run(_run())

def test_cycle616_whisper_stt_resets_and_retires_jobs_on_end_frame():
    import asyncio
    from pipecat.frames.frames import EndFrame, InputAudioRawFrame, VADUserStartedSpeakingFrame
    from pipecat.processors.frame_processor import FrameDirection
    from whisper_stt import FasterWhisperSTT

    async def _run():
        stt = FasterWhisperSTT(trim_lead_silence=False)
        pushed = []

        async def capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        stt.push_frame = capture

        await stt.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
        await stt.process_frame(
            InputAudioRawFrame(audio=b"\x01\x00" * 320, sample_rate=16000, num_channels=1),
            FrameDirection.DOWNSTREAM,
        )
        j_prefix = asyncio.create_task(asyncio.sleep(0, result="prefix"))
        j_spec = asyncio.create_task(asyncio.sleep(0, result="spec"))
        stt._jobs.append(j_prefix)
        stt._spec = (0, 640, j_spec)
        stt._commit = 320
        gen_before = stt._turn_gen

        end = EndFrame()
        await stt.process_frame(end, FrameDirection.DOWNSTREAM)
        assert len(stt._buf) == 0
        assert stt._commit == 0
        assert stt._jobs == []
        assert stt._spec is None
        assert stt._in_speech is False
        assert stt._turn_gen == gen_before + 1
        assert any(f is end for f in pushed)

        # Drain cancelled/retired tasks cleanly
        await asyncio.gather(j_prefix, j_spec, return_exceptions=True)

    asyncio.run(_run())


def test_cycle640_whisper_stt_early_supersede_skips_tail_and_validates_turn_src_id():
    """Cycle 640: superseded turn after prefix jobs skips tail transcription, and invalid stop frame.id is not stamped."""
    import asyncio
    from pipecat.frames.frames import (
        InputAudioRawFrame,
        TranscriptionFrame,
        VADUserStartedSpeakingFrame,
        VADUserStoppedSpeakingFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection
    from whisper_stt import TURN_SRC_KEY, _valid_cut_id

    assert _valid_cut_id(-1) is None
    assert _valid_cut_id(-4.2) is None
    assert _valid_cut_id(True) is None
    assert _valid_cut_id(0) == 0
    assert _valid_cut_id(77) == 77

    async def _run():
        # Part 1: Turn superseded during prefix gather must NOT run tail _transcribe
        stt = FasterWhisperSTT(prefix=False)
        pushed = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        stt.push_frame = _capture  # type: ignore[method-assign]
        speech = (np.ones(8000, dtype=np.int16) * 2000).tobytes()
        await stt.process_frame(InputAudioRawFrame(audio=speech, sample_rate=16000, num_channels=1), FrameDirection.DOWNSTREAM)

        gate = asyncio.Event()
        async def _fake_prefix_job():
            await gate.wait()
            return "prefix"

        stt._jobs.append(asyncio.create_task(_fake_prefix_job()))
        transcribe_calls = []

        def _should_not_run(audio):
            transcribe_calls.append(len(audio))
            return "tail"

        with patch.object(stt, "_transcribe", side_effect=_should_not_run):
            stop_task = asyncio.create_task(
                stt.process_frame(VADUserStoppedSpeakingFrame(), FrameDirection.DOWNSTREAM)
            )
            await asyncio.sleep(0)
            # Barge-in arrives while prefix job is still awaiting
            await stt.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
            gate.set()
            await stop_task

        assert transcribe_calls == [], f"tail _transcribe ran despite superseded turn: {transcribe_calls}"
        assert stt.superseded_turns == 1
        assert not any(isinstance(f, TranscriptionFrame) for f in pushed)

        # Part 2: Negative/invalid stop_frame.id must not be stamped into TURN_SRC_KEY
        pushed.clear()
        await stt.process_frame(InputAudioRawFrame(audio=speech, sample_rate=16000, num_channels=1), FrameDirection.DOWNSTREAM)
        bad_stop = VADUserStoppedSpeakingFrame()
        bad_stop.id = -5
        with patch.object(stt, "_transcribe", return_value="clean text"):
            await stt.process_frame(bad_stop, FrameDirection.DOWNSTREAM)

        tfs = [f for f in pushed if isinstance(f, TranscriptionFrame)]
        assert len(tfs) == 1
        assert TURN_SRC_KEY not in tfs[0].metadata
        await stt.cleanup()

    asyncio.run(_run())


def test_cycle679_whisper_stt_mode_switch_reset_and_transcription_error_forwards_stop():
    """Cycle 679: InterruptionFrame(source='mode_switch') resets FasterWhisperSTT, and prefix/spec/tail transcription errors increment errors without swallowing VADUserStoppedSpeakingFrame."""
    import asyncio
    from unittest.mock import patch
    from pipecat.frames.frames import (
        InputAudioRawFrame,
        InterruptionFrame,
        TranscriptionFrame,
        VADUserStoppedSpeakingFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection

    async def _run():
        stt = FasterWhisperSTT(prefix=False)
        pushed: list = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        stt.push_frame = _capture  # type: ignore[method-assign]
        speech = (np.ones(8000, dtype=np.int16) * 2000).tobytes()

        # Part 1: mode_switch resets buffered audio
        await stt.process_frame(InputAudioRawFrame(audio=speech, sample_rate=16000, num_channels=1), FrameDirection.DOWNSTREAM)
        assert len(stt._buf) > 0
        sw = InterruptionFrame()
        sw.metadata["source"] = "mode_switch"
        await stt.process_frame(sw, FrameDirection.DOWNSTREAM)
        assert len(stt._buf) == 0

        # Part 2: prefix job error + tail _transcribe error must increment stt.errors and STILL forward VADUserStoppedSpeakingFrame
        pushed.clear()
        await stt.process_frame(InputAudioRawFrame(audio=speech, sample_rate=16000, num_channels=1), FrameDirection.DOWNSTREAM)

        async def _boom_prefix():
            raise RuntimeError("prefix boom")

        stt._jobs.append(asyncio.create_task(_boom_prefix()))

        with patch.object(stt, "_transcribe", side_effect=RuntimeError("tail boom")):
            await stt.process_frame(VADUserStoppedSpeakingFrame(), FrameDirection.DOWNSTREAM)

        assert stt.errors == 2
        assert any(isinstance(f, VADUserStoppedSpeakingFrame) for f in pushed)
        assert not any(isinstance(f, TranscriptionFrame) for f in pushed)
        await stt.cleanup()

    asyncio.run(_run())


def test_cycle715_whisper_stt_preslices_oversized_audio_frame_and_bounds_transcript():
    """Cycle 715: FasterWhisperSTT pre-slices single oversized InputAudioRawFrame before extending _buf and clamps joined transcript to _MAX_TEXT_CHARS."""
    import asyncio
    from unittest.mock import patch
    import whisper_stt
    from pipecat.frames.frames import (
        InputAudioRawFrame,
        TranscriptionFrame,
        VADUserStoppedSpeakingFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection

    async def _run():
        stt = FasterWhisperSTT(prefix=False, max_buffer_s=1.0)
        pushed: list = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        stt.push_frame = _capture  # type: ignore[method-assign]
        # 3 seconds of 16 kHz PCM16 (> max_buffer_s=1.0s => 32000 bytes) in a single frame
        huge_pcm = (np.ones(16000 * 3, dtype=np.int16) * 2000).tobytes()
        await stt.process_frame(InputAudioRawFrame(audio=huge_pcm, sample_rate=16000, num_channels=1), FrameDirection.DOWNSTREAM)
        assert len(stt._buf) == 32000
        assert stt.buffer_trims >= 1

        # Oversized transcript clamped to _MAX_TEXT_CHARS
        with patch.object(stt, "_transcribe", return_value="w" * (whisper_stt._MAX_TEXT_CHARS + 1000)):
            await stt.process_frame(VADUserStoppedSpeakingFrame(), FrameDirection.DOWNSTREAM)
        tfs = [f for f in pushed if isinstance(f, TranscriptionFrame)]
        assert len(tfs) == 1
        assert len(tfs[0].text) == whisper_stt._MAX_TEXT_CHARS
        await stt.cleanup()

    asyncio.run(_run())


def test_cycle727_whisper_stt_mapping_reset_bounded_cut_id_and_control_char_user_id():
    """Cycle 727: FasterWhisperSTT bounds _valid_cut_id, rejects control-char user_id, and accepts MappingProxyType reset."""
    import asyncio
    import sys
    from types import MappingProxyType
    from pipecat.frames.frames import InterruptionFrame
    from pipecat.processors.frame_processor import FrameDirection
    from whisper_stt import FasterWhisperSTT, _valid_cut_id

    assert _valid_cut_id(sys.maxsize) == sys.maxsize
    assert _valid_cut_id(sys.maxsize + 1) is None
    assert _valid_cut_id(float(sys.maxsize) * 2.0) is None

    assert FasterWhisperSTT(user_id="bad\x00user").user_id == "user"
    assert FasterWhisperSTT(user_id="bad\nuser").user_id == "user"
    assert FasterWhisperSTT(user_id="   ").user_id == "user"
    assert FasterWhisperSTT(user_id="  alice  ").user_id == "alice"

    async def _run():
        stt = FasterWhisperSTT(user_id="alice")
        stt._buf.extend(b"\x01\x02" * 100)
        stt._in_speech = True
        out = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            out.append(frame)

        stt.push_frame = _capture

        intr = InterruptionFrame()
        intr.metadata = MappingProxyType({"source": "mode_switch"})
        await stt.process_frame(intr, FrameDirection.DOWNSTREAM)
        assert len(stt._buf) == 0
        assert stt._in_speech is False
        assert intr in out

    asyncio.run(_run())


def test_cycle742_model_name_validation_join_parts_and_filter_segments(monkeypatch):
    from types import SimpleNamespace
    import pytest
    import whisper_stt as ws

    for bad in (b"tiny.en", bytearray(b"tiny.en"), memoryview(b"tiny.en"), "", "   ", "tiny\x00.en", "tiny\n.en", "a" * 4097, None, 123):
        with pytest.raises(ValueError):
            ws.load_model(bad)  # type: ignore[arg-type]

    monkeypatch.setenv("VS_WHISPER_MODEL", "bad\x07model")
    stt_env = ws.FasterWhisperSTT(model="also\nbad")
    assert stt_env.model_name == "tiny.en"

    assert ws.join_parts("hello") == ""  # type: ignore[arg-type]
    assert ws.join_parts(b"hello") == ""  # type: ignore[arg-type]
    assert ws.join_parts(None) == ""  # type: ignore[arg-type]
    assert ws.join_parts(["Hello.", None, 42, "World."]) == "Hello world."  # type: ignore[list-item]

    segs = [SimpleNamespace(text=123), SimpleNamespace(text=b"bytes"), SimpleNamespace(text="  valid text  ")]
    assert stt_env._filter_segments(segs) == "valid text"
