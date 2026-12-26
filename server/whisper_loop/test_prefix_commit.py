"""Prefix-commit bookkeeping in FasterWhisperSTT (no model call: _transcribe stubbed)."""
import asyncio

import numpy as np
import pytest

pytest.importorskip("faster_whisper")
from whisper_stt import FasterWhisperSTT  # noqa: E402


def _frame(loud: bool, rate=16000):
    n = rate * 20 // 1000
    return (np.full(n, 3000 if loud else 0, dtype=np.int16)).tobytes()


def test_pause_commits_prefix_once():
    async def run():
        stt = FasterWhisperSTT(prefix=True)
        stt._transcribe = lambda a: f"seg{len(a)}"
        for loud in [True] * 10 + [False] * 20 + [True] * 5:
            stt._buf.extend(_frame(loud))
            stt._track_pause(_frame(loud))
        assert stt.prefix_commits == 1
        assert 0 < stt._commit < len(stt._buf)
        await asyncio.gather(*stt._jobs)
    asyncio.run(run())


def test_off_by_default_never_commits(monkeypatch):
    monkeypatch.delenv("VS_WHISPER_PREFIX", raising=False)
    stt = FasterWhisperSTT()
    assert stt.prefix is False


def test_auto_window_fits_audio(monkeypatch):
    monkeypatch.setenv("VS_WHISPER_CHUNK", "auto")
    stt = FasterWhisperSTT()
    assert stt.window_for(np.zeros(16000 * 2)) == 5
    assert stt.window_for(np.zeros(int(16000 * 8.2))) == 10
    assert stt.window_for(np.zeros(16000 * 40)) == 30
    monkeypatch.setenv("VS_WHISPER_CHUNK", "")
    assert FasterWhisperSTT().window_for(np.zeros(16000)) is None


def test_join_parts_drops_pause_sentence_break():
    from whisper_stt import join_parts
    assert join_parts(["And so my fellow Americans.", "Ask not!"]) == "And so my fellow Americans ask not!"
    assert join_parts(["Well.", "I think so."]) == "Well I think so."
    assert join_parts(["Call", "NASA now."]) == "Call NASA now."
    assert join_parts(["only one"]) == "only one"


def test_short_ambient_burst_below_min_voiced_does_not_commit():
    """Short ambient knocks/claps (< min_prefix_voiced_ms) must not launch prefix STT jobs."""
    async def run():
        stt = FasterWhisperSTT(prefix=True)
        stt._transcribe = lambda a: f"seg{len(a)}"
        for loud in [True] * 4 + [False] * 25:  # 80 ms knock + 500 ms silence
            stt._buf.extend(_frame(loud))
            stt._track_pause(_frame(loud))
        assert stt.prefix_commits == 0
        assert stt._jobs == []
    asyncio.run(run())


def test_vad_idle_gates_prefix_commit_and_bounds_preroll():
    """Once VAD is active, idle/bot-playback bursts never commit prefix jobs and _buf stays bounded."""
    from pipecat.frames.frames import (
        InputAudioRawFrame,
        VADUserStartedSpeakingFrame,
        VADUserStoppedSpeakingFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection

    async def run():
        stt = FasterWhisperSTT(prefix=True, trim_lead_silence=True)
        stt._transcribe = lambda a: "ok"
        pushed = []
        async def fake_push(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)
        stt.push_frame = fake_push

        # Complete Turn 1 via VAD so _vad_seen is True and _in_speech returns to False
        await stt.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
        for _ in range(10):
            await stt.process_frame(InputAudioRawFrame(audio=_frame(True), sample_rate=16000, num_channels=1), FrameDirection.DOWNSTREAM)
        await stt.process_frame(VADUserStoppedSpeakingFrame(), FrameDirection.DOWNSTREAM)
        assert stt.transcripts == ["ok"]
        assert stt._jobs == []

        # Between turns (bot playback + ambient bursts): >2.5 s of bursts + silence while VAD is idle
        for _ in range(3):
            for loud in [True] * 12 + [False] * 30:  # 240 ms burst + 600 ms silence
                await stt.process_frame(InputAudioRawFrame(audio=_frame(loud), sample_rate=16000, num_channels=1), FrameDirection.DOWNSTREAM)
        assert stt.prefix_commits == 0
        assert stt._jobs == []
        assert len(stt._buf) <= 16000 * 2 * 2  # rolling preroll stays bounded <= 2 s

        # Turn 2: VAD starts -> real mid-utterance pause commits normally
        await stt.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
        for loud in [True] * 12 + [False] * 20 + [True] * 5:
            await stt.process_frame(InputAudioRawFrame(audio=_frame(loud), sample_rate=16000, num_channels=1), FrameDirection.DOWNSTREAM)
        assert stt.prefix_commits == 1
        assert len(stt._jobs) == 1
        await stt.process_frame(VADUserStoppedSpeakingFrame(), FrameDirection.DOWNSTREAM)
        assert stt._jobs == []
    asyncio.run(run())


def test_faster_whisper_stt_reset_and_disconnect_interruption():
    """FasterWhisperSTT.reset() and disconnect InterruptionFrame drop partial audio,
    speech state, and in-flight prefix/spec jobs without affecting normal acoustic barge-in."""
    from pipecat.frames.frames import (
        InputAudioRawFrame,
        InterruptionFrame,
        VADUserStartedSpeakingFrame,
        VADUserStoppedSpeakingFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection
    from whisper_stt import FasterWhisperSTT

    async def run():
        from pipecat.clocks.system_clock import SystemClock
        from pipecat.processors.frame_processor import FrameProcessorSetup
        from pipecat.utils.asyncio.task_manager import TaskManager

        stt = FasterWhisperSTT(prefix=True, pause_ms=200.0, silence_rms=400.0, min_prefix_voiced_ms=120.0)
        await stt.setup(FrameProcessorSetup(clock=SystemClock(), task_manager=TaskManager(), pipeline_worker=None))  # type: ignore[arg-type]
        try:
            stt.spec_ms = 120.0
            stt._transcribe = lambda a: "partial"
            pushed = []

            async def fake_push(frame, direction=FrameDirection.DOWNSTREAM):
                pushed.append(frame)

            stt.push_frame = fake_push

            # Start speaking and trigger a prefix commit + trailing audio
            await stt.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
            for loud in [True] * 10 + [False] * 12 + [True] * 8:
                await stt.process_frame(
                    InputAudioRawFrame(audio=_frame(loud), sample_rate=16000, num_channels=1),
                    FrameDirection.DOWNSTREAM,
                )
            assert len(stt._buf) > 0
            assert stt._in_speech is True
            assert len(stt._jobs) == 1

            # Normal acoustic barge-in InterruptionFrame MUST NOT clear buffered user speech
            acoustic = InterruptionFrame()
            acoustic.metadata["source"] = "acoustic"
            await stt.process_frame(acoustic, FrameDirection.DOWNSTREAM)
            assert len(stt._buf) > 0
            assert stt._in_speech is True
            assert len(stt._jobs) == 1

            # Disconnect InterruptionFrame MUST clear buffer, jobs, spec, and speech state
            disc = InterruptionFrame()
            disc.metadata["source"] = "disconnect"
            await stt.process_frame(disc, FrameDirection.DOWNSTREAM)
            assert len(stt._buf) == 0
            assert stt._commit == 0
            assert stt._silent_ms == 0.0
            assert stt._voiced is False
            assert stt._voiced_ms == 0.0
            assert stt._in_speech is False
            assert stt._jobs == []
            assert stt._spec is None
            assert stt._vad_seen is True

            # A stray VADUserStoppedSpeakingFrame after reset must NOT transcribe anything
            await stt.process_frame(VADUserStoppedSpeakingFrame(), FrameDirection.DOWNSTREAM)
            assert stt.transcripts == []
        finally:
            await stt.cleanup()

    asyncio.run(run())


def test_min_prefix_env_override(monkeypatch):
    from whisper_stt import FasterWhisperSTT as _STT
    monkeypatch.delenv("VS_WHISPER_MIN_PREFIX_MS", raising=False)
    assert _STT(prefix=True).min_prefix_voiced_ms == 160.0
    monkeypatch.setenv("VS_WHISPER_MIN_PREFIX_MS", "800")
    assert _STT(prefix=True).min_prefix_voiced_ms == 800.0
    assert _STT(prefix=True, min_prefix_voiced_ms=50.0).min_prefix_voiced_ms == 50.0  # explicit arg wins
    for bad in ("-5", "abc", "1e9", "20000", ""):
        monkeypatch.setenv("VS_WHISPER_MIN_PREFIX_MS", bad)
        assert _STT(prefix=True).min_prefix_voiced_ms == 160.0
