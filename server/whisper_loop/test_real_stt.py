"""Real faster-whisper STT inside the running whisper_loop pipeline (skips if not installed)."""

from __future__ import annotations

import asyncio
import os
import sys
from pathlib import Path

import pytest

_HERE = Path(__file__).resolve().parent
for p in (_HERE, _HERE.parent / "speak_state"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

pytest.importorskip("faster_whisper")

from pipecat.frames.frames import InputAudioRawFrame, TextFrame, VADUserStoppedSpeakingFrame  # noqa: E402
from pipecat.pipeline.pipeline import Pipeline  # noqa: E402
from pipecat.tests.utils import run_test  # noqa: E402

from loop import StubLLM, StubTTS  # noqa: E402
from whisper_stt import FasterWhisperSTT, load_model  # noqa: E402

CLIP = _HERE.parents[1] / "fixtures" / "audio" / "probe_clip_24k.pcm"


def test_clip_frames_to_transcript_to_reply():
    pcm = CLIP.read_bytes()
    step = 24000 * 2 * 20 // 1000  # 20 ms frames
    frames = [InputAudioRawFrame(audio=pcm[i:i + step], sample_rate=24000, num_channels=1)
              for i in range(0, len(pcm), step)]
    frames.append(VADUserStoppedSpeakingFrame())
    load_model()  # warm the model so the timing is STT, not load
    stt = FasterWhisperSTT()
    down, _ = asyncio.run(run_test(Pipeline([stt, StubLLM(), StubTTS()]), frames_to_send=frames))
    assert stt.transcripts and "fellow americans" in stt.transcripts[0].lower()
    replies = [f.text for f in down if type(f) is TextFrame]
    assert replies and replies[0].startswith("[whisper-llm] ")
    assert stt.last_latency_ms is not None and stt.last_latency_ms > 0
    print(f"pipeline STT end-of-speech -> transcript: {stt.last_latency_ms:.1f} ms")


def test_stt_threads_env(monkeypatch):
    import whisper_stt

    monkeypatch.setenv("VS_WHISPER_THREADS", "2")
    assert whisper_stt.stt_threads() == 2
    monkeypatch.setenv("VS_WHISPER_THREADS", "x")
    assert whisper_stt.stt_threads() == min(4, __import__("os").cpu_count() or 1)
