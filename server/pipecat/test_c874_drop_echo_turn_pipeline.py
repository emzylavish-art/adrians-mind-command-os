"""Cycle 874: pipeline-level check AcousticBargeIn -> FasterWhisperSTT for VS_ACOUSTIC_DROP_ECHO_TURN.

A held-echo VAD segment during bot speech must produce no TranscriptionFrame with the opt-in on (and must with it
off), and the echo audio must not leak into the next real turn's STT input.
"""
import asyncio
import sys
from pathlib import Path
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "whisper_loop"))

ECHO, REAL = 2000, 6000  # int16 levels that tag where each sample came from


def _chunk(level, ms=20):
    return (np.ones(16 * ms, dtype=np.int16) * level).tobytes()


async def _scenario(monkeypatch, drop: bool):
    from pipecat.clocks.system_clock import SystemClock
    from pipecat.frames.frames import (BotStartedSpeakingFrame, InputAudioRawFrame, TranscriptionFrame,
                                       VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame)
    from pipecat.processors.frame_processor import FrameDirection, FrameProcessorSetup
    from pipecat.utils.asyncio.task_manager import TaskManager
    from whisper_stt import FasterWhisperSTT
    from ws_server import AcousticBargeIn, BotSpeechMonitor

    for k in ("VS_ACOUSTIC_VAD_MIN_DT_RMS", "VS_ACOUSTIC_VAD_STALE_DT_MS", "VS_ACOUSTIC_DROP_ECHO_TURN"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("VS_ACOUSTIC_VAD_EMPTY_DT_RESTART_MS", "300")
    monkeypatch.setenv("VS_WHISPER_TRIM_LEAD", "1")
    if drop:
        monkeypatch.setenv("VS_ACOUSTIC_DROP_ECHO_TURN", "1")
    mon = BotSpeechMonitor()
    mon.speaking = True
    bi = AcousticBargeIn(mon, fast_dt_frames=3, fast_dt_min_rms=3500.0)
    stt = FasterWhisperSTT(trim_lead_silence=True)
    await stt.setup(FrameProcessorSetup(clock=SystemClock(), task_manager=TaskManager(), pipeline_worker=None))  # type: ignore[arg-type]
    out, seen = [], []
    D = FrameDirection.DOWNSTREAM

    async def _to_stt(frame, direction=D):
        await stt.process_frame(frame, direction)

    async def _cap(frame, direction=D):
        out.append(frame)

    bi.push_frame = _to_stt  # type: ignore[method-assign]
    stt.push_frame = _cap  # type: ignore[method-assign]

    def _fake(audio):
        seen.append(np.asarray(audio, dtype=np.float32).copy())
        return "Thank you for your support." if len(seen) == 1 and not drop else "What is the weather like in Lagos?"

    async def audio(level, n):
        for _ in range(n):
            await bi.process_frame(InputAudioRawFrame(audio=_chunk(level), sample_rate=16000, num_channels=1), D)

    try:
        with patch.object(stt, "_transcribe", side_effect=_fake):
            await bi.process_frame(BotStartedSpeakingFrame(), FrameDirection.UPSTREAM)
            await audio(0, 10)
            await bi.process_frame(VADUserStartedSpeakingFrame(), D)  # echo onset right after bot (re)start -> held
            await audio(ECHO, 50)  # 1 s echo
            await bi.process_frame(VADUserStoppedSpeakingFrame(), D)
            await asyncio.sleep(0.05)
            mon.speaking = False  # bot finished
            await audio(0, 25)  # 0.5 s silence
            await bi.process_frame(VADUserStartedSpeakingFrame(), D)
            await audio(REAL, 50)
            await bi.process_frame(VADUserStoppedSpeakingFrame(), D)
            await asyncio.sleep(0.05)
    finally:
        await stt.cleanup()
    tx = [f.text for f in out if isinstance(f, TranscriptionFrame)]
    return bi, stt, tx, seen


def _echo_samples(a):
    return int(np.sum(np.abs(a * 32768.0 - ECHO) < 50))


def test_cycle874_pipeline_drop_on_discards_echo_and_keeps_real_turn(monkeypatch):
    bi, stt, tx, seen = asyncio.run(_scenario(monkeypatch, True))
    assert bi.echo_turns_dropped == 1 and getattr(stt, "echo_turns_discarded", 0) == 1
    assert tx == ["What is the weather like in Lagos?"]
    assert len(seen) == 1 and _echo_samples(seen[0]) == 0  # no echo audio leaked into the real turn


def test_cycle874_pipeline_drop_off_transcribes_echo(monkeypatch):
    bi, stt, tx, seen = asyncio.run(_scenario(monkeypatch, False))
    assert bi.echo_turns_dropped == 0
    assert tx[0] == "Thank you for your support." and len(tx) == 2
