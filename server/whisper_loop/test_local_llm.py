"""Real local LLM in a running pipeline: streams a reply, stops on interruption (skips if absent)."""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import pytest

_HERE = Path(__file__).resolve().parent
for p in (_HERE, _HERE.parent / "speak_state"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

pytest.importorskip("llama_cpp")

from pipecat.frames.frames import (
    InterruptionFrame,
    TextFrame,
    TranscriptionFrame,
    VADUserStartedSpeakingFrame,
)  # noqa: E402
from pipecat.pipeline.pipeline import Pipeline  # noqa: E402
from pipecat.tests.utils import SleepFrame, run_test  # noqa: E402

from local_llm import TURN_SRC_KEY, LocalLLM, _clause_done, model_available  # noqa: E402

pytestmark = pytest.mark.skipif(not model_available(), reason="GGUF model not downloaded")


def test_clause_rule():
    assert _clause_done("Hello,") and _clause_done("one two three four five six")
    assert not _clause_done("one two")


def test_local_llm_streams_tagged_reply():
    llm = LocalLLM(max_tokens=24)
    t = TranscriptionFrame(text="Say hello in five words.", user_id="u", timestamp="0")
    down, _ = asyncio.run(run_test(Pipeline([llm]), frames_to_send=[t, SleepFrame(sleep=4.0)]))
    replies = [f for f in down if isinstance(f, TextFrame) and not isinstance(f, TranscriptionFrame)]
    assert replies and all(f.metadata.get(TURN_SRC_KEY) == t.id for f in replies)
    assert llm.ttft_ms and llm.first_clause_ms and llm.first_clause_ms[0] >= llm.ttft_ms[0]


def test_normalize_end_keeps_question_mark():
    from local_llm import normalize_end
    assert normalize_end("ask not!") == "ask not"
    assert normalize_end("ask not. ") == "ask not"
    assert normalize_end("ask not?") == "ask not?"


def test_local_llm_bargein_overlapping_turns_serialized():
    """Barge-in mid-generation immediately followed by a new turn must not race on the
    shared Llama C++ context (SIGABRT or silent empty reply) and must emit Turn 2's reply."""
    llm = LocalLLM(max_tokens=32)
    t1 = TranscriptionFrame(text="Count slowly from one to twenty.", user_id="u", timestamp="0")
    inter = InterruptionFrame()
    t2 = TranscriptionFrame(text="What is the weather like in Lagos?", user_id="u", timestamp="1")
    down, _ = asyncio.run(
        run_test(
            Pipeline([llm]),
            frames_to_send=[t1, SleepFrame(sleep=0.06), inter, t2, SleepFrame(sleep=5.0)],
        )
    )
    replies = [f for f in down if isinstance(f, TextFrame) and not isinstance(f, TranscriptionFrame)]
    t2_replies = [f for f in replies if f.metadata.get(TURN_SRC_KEY) == t2.id]
    assert llm.errors == 0
    assert llm.cancelled >= 1
    assert t2_replies, f"Turn 2 reply dropped after barge-in; got replies={replies}"
    assert any(f.text.strip() for f in t2_replies)


def test_local_llm_reset_stops_inflight_generation_and_recovers():
    """Calling LocalLLM.reset() mid-generation must stop the worker cleanly (0 errors,
    cancelled >= 1) and allow a subsequent turn to generate a clean reply."""
    async def run():
        llm = LocalLLM(max_tokens=32)
        out = []

        async def _push(frame, direction=FrameDirection.DOWNSTREAM):
            out.append(frame)

        llm.push_frame = _push
        t1 = TranscriptionFrame(text="Count slowly from one to twenty.", user_id="c1", timestamp="0")
        await llm.process_frame(t1, FrameDirection.DOWNSTREAM)
        await asyncio.sleep(0.06)
        llm.reset()
        await asyncio.sleep(0.2)
        out.clear()

        t2 = TranscriptionFrame(text="Say hello in three words.", user_id="c2", timestamp="1")
        await llm.process_frame(t2, FrameDirection.DOWNSTREAM)
        await asyncio.gather(*list(llm._tasks), return_exceptions=True)

        t2_replies = [
            f for f in out
            if isinstance(f, TextFrame)
            and not isinstance(f, TranscriptionFrame)
            and f.metadata.get(TURN_SRC_KEY) == t2.id
        ]
        stale_t1 = [
            f for f in out
            if isinstance(f, TextFrame)
            and not isinstance(f, TranscriptionFrame)
            and f.metadata.get(TURN_SRC_KEY) == t1.id
        ]
        assert llm.errors == 0
        assert llm.cancelled >= 1
        assert stale_t1 == []
        assert t2_replies and any(f.text.strip() for f in t2_replies)
        await llm.cleanup()

    from pipecat.processors.frame_processor import FrameDirection
    asyncio.run(run())


def test_local_llm_cancels_pre_tts_generation_on_vad_user_started_speaking():
    """If the user resumes speaking during pre-TTS LocalLLM generation (before TTSStartedFrame,
    so AcousticBargeIn does not emit InterruptionFrame), LocalLLM must cancel the in-flight
    turn on VADUserStartedSpeakingFrame, emit zero TextFrames for Turn 1, drop any stale
    pre-VAD TranscriptionFrame, and still answer Turn 2 cleanly."""
    from pipecat.processors.frame_processor import FrameDirection

    async def run():
        llm = LocalLLM(max_tokens=32)
        out = []

        async def _push(frame, direction=FrameDirection.DOWNSTREAM):
            out.append(frame)

        llm.push_frame = _push
        t1 = TranscriptionFrame(text="Explain the history of astronomy in detail.", user_id="u", timestamp="0")
        await llm.process_frame(t1, FrameDirection.DOWNSTREAM)
        # User resumes speaking 30 ms into pre-TTS generation (before first clause pushes)
        await asyncio.sleep(0.03)
        vad_start = VADUserStartedSpeakingFrame()
        await llm.process_frame(vad_start, FrameDirection.DOWNSTREAM)
        await asyncio.gather(*list(llm._tasks), return_exceptions=True)

        # Stale TranscriptionFrame whose id predates vad_start must also be dropped
        stale = TranscriptionFrame(text="Stale pre-VAD transcript.", user_id="u", timestamp="0")
        stale.id = vad_start.id - 1
        await llm.process_frame(stale, FrameDirection.DOWNSTREAM)
        await asyncio.gather(*list(llm._tasks), return_exceptions=True)

        t1_replies = [
            f for f in out
            if isinstance(f, TextFrame)
            and not isinstance(f, TranscriptionFrame)
            and f.metadata.get(TURN_SRC_KEY) in (t1.id, stale.id)
        ]
        assert llm.vad_cancelled == 1
        assert llm.cancelled >= 1
        assert t1_replies == [], f"pre-TTS reply leaked after user resumed speaking: {t1_replies}"

        # Subsequent Turn 2 (id > vad_start.id) must generate cleanly
        t2 = TranscriptionFrame(text="Say hello in three words.", user_id="u", timestamp="1")
        assert t2.id > vad_start.id
        await llm.process_frame(t2, FrameDirection.DOWNSTREAM)
        await asyncio.gather(*list(llm._tasks), return_exceptions=True)

        t2_replies = [
            f for f in out
            if isinstance(f, TextFrame)
            and not isinstance(f, TranscriptionFrame)
            and f.metadata.get(TURN_SRC_KEY) == t2.id
        ]
        assert llm.errors == 0
        assert t2_replies and any(f.text.strip() for f in t2_replies)
        await llm.cleanup()

    asyncio.run(run())


def test_local_llm_drops_late_transcription_whose_turn_src_predates_vad_start():
    """When FasterWhisperSTT finishes after a newer VADUserStartedSpeakingFrame was allocated,
    TranscriptionFrame.id > vad_start.id, but metadata[TURN_SRC_KEY] == stop_frame.id < vad_start.id.
    LocalLLM must drop it (stale_transcripts_dropped == 1) and still answer Turn 2 cleanly."""
    from pipecat.frames.frames import VADUserStoppedSpeakingFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def run():
        llm = LocalLLM(max_tokens=24)
        out = []

        async def _push(frame, direction=FrameDirection.DOWNSTREAM):
            out.append(frame)

        llm.push_frame = _push
        t1_stop = VADUserStoppedSpeakingFrame()
        t2_vad_start = VADUserStartedSpeakingFrame()
        assert t2_vad_start.id > t1_stop.id

        # Simulate Pipecat SystemFrame ordering: t2_vad_start reaches LocalLLM first
        await llm.process_frame(t2_vad_start, FrameDirection.DOWNSTREAM)

        # Late Turn-1 TranscriptionFrame allocated AFTER t2_vad_start, stamped with t1_stop.id
        late_t1 = TranscriptionFrame(text="And so my fellow Americans.", user_id="u", timestamp="0")
        assert late_t1.id > t2_vad_start.id
        late_t1.metadata[TURN_SRC_KEY] = t1_stop.id
        await llm.process_frame(late_t1, FrameDirection.DOWNSTREAM)
        await asyncio.gather(*list(llm._tasks), return_exceptions=True)

        assert llm.stale_transcripts_dropped == 1
        t1_replies = [f for f in out if isinstance(f, TextFrame) and not isinstance(f, TranscriptionFrame)]
        assert t1_replies == [], f"stale Turn-1 reply leaked: {t1_replies}"

        # Turn 2 stopped AFTER t2_vad_start -> must generate cleanly tagged with t2_stop.id
        t2_stop = VADUserStoppedSpeakingFrame()
        t2 = TranscriptionFrame(text="Say hello in three words.", user_id="u", timestamp="1")
        t2.metadata[TURN_SRC_KEY] = t2_stop.id
        await llm.process_frame(t2, FrameDirection.DOWNSTREAM)
        await asyncio.gather(*list(llm._tasks), return_exceptions=True)

        t2_replies = [
            f for f in out
            if isinstance(f, TextFrame)
            and not isinstance(f, TranscriptionFrame)
            and f.metadata.get(TURN_SRC_KEY) == t2_stop.id
        ]
        assert llm.errors == 0
        assert t2_replies and any(f.text.strip() for f in t2_replies)
        await llm.cleanup()

    asyncio.run(run())
