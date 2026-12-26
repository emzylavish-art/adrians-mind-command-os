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


def test_local_llm_config_validation_and_blank_env_fallback(monkeypatch):
    """Blank VS_LLM_GGUF falls back to MODEL; invalid max_tokens/max_prompt_chars raise;
    reset() ignores bool/NaN cut_below_id and advances on valid int."""
    from local_llm import MODEL

    monkeypatch.setenv("VS_LLM_GGUF", "   ")
    llm = LocalLLM()
    assert llm.model_path == MODEL

    for bad in (0, -3, True):
        with pytest.raises(ValueError):
            LocalLLM(max_tokens=bad)
        with pytest.raises(ValueError):
            LocalLLM(max_prompt_chars=bad)

    llm.reset(cut_below_id=True)  # type: ignore[arg-type]
    llm.reset(cut_below_id=float("nan"))  # type: ignore[arg-type]
    assert llm.cut_below_id == 0
    llm.reset(cut_below_id=42)
    assert llm.cut_below_id == 42


def test_local_llm_skips_punctuation_only_prompt_after_strip_end(monkeypatch):
    """With VS_LLM_STRIP_END=1, punctuation-only transcripts normalize to empty and
    must not spawn a generation worker."""
    from pipecat.processors.frame_processor import FrameDirection

    monkeypatch.setenv("VS_LLM_STRIP_END", "1")

    async def run():
        llm = LocalLLM(max_tokens=16)
        out = []

        async def _push(frame, direction=FrameDirection.DOWNSTREAM):
            out.append(frame)

        llm.push_frame = _push
        t = TranscriptionFrame(text="...!", user_id="u", timestamp="0")
        await llm.process_frame(t, FrameDirection.DOWNSTREAM)
        assert len(llm._tasks) == 0
        replies = [f for f in out if isinstance(f, TextFrame) and not isinstance(f, TranscriptionFrame)]
        assert replies == []
        await llm.cleanup()

    asyncio.run(run())


def test_local_llm_truncates_oversized_prompt_and_handles_malformed_chunks(monkeypatch):
    """Oversized prompts are truncated to max_prompt_chars, malformed stream chunks are
    skipped without crashing, and bool TURN_SRC_KEY falls back to frame.id."""
    import local_llm
    from pipecat.processors.frame_processor import FrameDirection

    seen_prompts: list[str] = []

    class FakeLlama:
        def reset(self):
            pass

        def set_cache(self, _):
            pass

        def create_chat_completion(self, messages, max_tokens, stream, temperature):
            seen_prompts.append(messages[-1]["content"])
            yield {}
            yield {"choices": []}
            yield {"choices": [{"delta": {"content": "Short reply."}}]}

    monkeypatch.setattr(local_llm, "load_llm", lambda path=None: FakeLlama())

    async def run():
        llm = LocalLLM(max_tokens=16, max_prompt_chars=40)
        out = []

        async def _push(frame, direction=FrameDirection.DOWNSTREAM):
            out.append(frame)

        llm.push_frame = _push
        t = TranscriptionFrame(text="x" * 200, user_id="u", timestamp="0")
        t.metadata[TURN_SRC_KEY] = True  # bool must not be treated as int turn id
        await llm.process_frame(t, FrameDirection.DOWNSTREAM)
        await asyncio.gather(*list(llm._tasks), return_exceptions=True)

        replies = [f for f in out if isinstance(f, TextFrame) and not isinstance(f, TranscriptionFrame)]
        assert llm.errors == 0
        assert len(seen_prompts) == 1 and len(seen_prompts[0]) == 40
        assert len(replies) == 1 and replies[0].metadata.get(TURN_SRC_KEY) == t.id
        assert llm.ttft_ms and llm.ttft_ms[0] >= 0.0
        await llm.cleanup()

    asyncio.run(run())


def test_local_llm_strip_end_whitespace_padded_env(monkeypatch):
    import local_llm
    from pipecat.processors.frame_processor import FrameDirection

    monkeypatch.setenv("VS_LLM_STRIP_END", " 1 ")
    seen = []

    class _FakeLLM:
        def create_chat_completion(self, messages, max_tokens, stream, temperature):
            seen.append(messages[-1]["content"])
            yield {"choices": [{"delta": {"content": "ok."}}]}

    monkeypatch.setattr(local_llm, "load_llm", lambda _p=None: _FakeLLM())

    async def _run():
        llm = LocalLLM()
        out = []
        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            out.append(frame)
        llm.push_frame = _capture
        await llm.process_frame(
            TranscriptionFrame(text="hello there.", user_id="u", timestamp="0"),
            FrameDirection.DOWNSTREAM,
        )
        if llm._task is not None:
            await llm._task
        assert seen == ["hello there"]

    asyncio.run(_run())


def test_cycle556_local_llm_overflow_cut_id_non_dict_meta_and_malformed_choices(monkeypatch):
    import local_llm
    from pipecat.frames.frames import InterruptionFrame, VADUserStartedSpeakingFrame
    from pipecat.processors.frame_processor import FrameDirection

    # Huge int cut_below_id must not raise OverflowError in _valid_cut_id / reset()
    huge = 10**400
    assert local_llm._valid_cut_id(huge) is None
    assert local_llm._valid_cut_id(True) is None
    assert local_llm._valid_cut_id(float("inf")) is None

    class _WeirdChoicesLLM:
        def create_chat_completion(self, messages, max_tokens, stream, temperature):
            yield {"choices": {"not": "a-list"}}
            yield {"choices": 42}
            yield {"choices": [{"delta": {"content": 123}}]}
            yield {"choices": [{"delta": {"content": "clean reply."}}]}

    monkeypatch.setattr(local_llm, "load_llm", lambda _p=None: _WeirdChoicesLLM())

    async def _run():
        llm = LocalLLM()
        out = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            out.append(frame)

        llm.push_frame = _capture

        # Non-int / bool frame.id on InterruptionFrame and VADUserStartedSpeakingFrame must not crash
        f_int = InterruptionFrame()
        f_int.id = True  # type: ignore[assignment]
        await llm.process_frame(f_int, FrameDirection.DOWNSTREAM)
        assert llm.cut_below_id == 0

        f_vad = VADUserStartedSpeakingFrame()
        f_vad.id = None  # type: ignore[assignment]
        await llm.process_frame(f_vad, FrameDirection.DOWNSTREAM)
        assert llm.cut_below_id == 0

        # Non-dict truthy metadata on TranscriptionFrame must not raise AttributeError
        tf = TranscriptionFrame(text="hello", user_id="u", timestamp="0")
        tf.metadata = ["bad-meta"]  # type: ignore[assignment]
        await llm.process_frame(tf, FrameDirection.DOWNSTREAM)
        if llm._task is not None:
            await llm._task

        assert llm.errors == 0
        assert llm.replies == ["clean reply."]
        llm.reset(cut_below_id=huge)
        assert llm.cut_below_id == 0
        await llm.cleanup()

    asyncio.run(_run())
def test_cycle583_cancel_frame_and_task_cancellation_set_stop_event():
    import threading
    from pipecat.frames.frames import CancelFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def run():
        llm = LocalLLM(max_tokens=16)
        pushed = []

        async def fake_push(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        llm.push_frame = fake_push

        # CancelFrame resets active stop event and increments generation
        stop1 = threading.Event()
        llm._stop = stop1
        gen_before = llm._gen
        await llm.process_frame(CancelFrame(), FrameDirection.DOWNSTREAM)
        assert stop1.is_set()
        assert llm._stop is None
        assert llm._gen == gen_before + 1
        assert any(isinstance(f, CancelFrame) for f in pushed)

        # Cancelling _generate externally must still set stop event in finally
        stop2 = threading.Event()
        llm._stop = stop2
        task = asyncio.create_task(
            llm._generate("hello", src_id=1, gen=llm._gen, direction=FrameDirection.DOWNSTREAM, stop=stop2)
        )
        await asyncio.sleep(0)
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        assert stop2.is_set()
        assert llm._stop is None

    asyncio.run(run())


def test_cycle611_cancel_frame_advances_watermark_and_drops_stale_transcription():
    from pipecat.frames.frames import CancelFrame, TranscriptionFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def run():
        llm = LocalLLM()
        pushed = []

        async def fake_push(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        llm.push_frame = fake_push
        cf = CancelFrame()
        cf.id = 200
        await llm.process_frame(cf, FrameDirection.DOWNSTREAM)
        assert llm.cut_below_id == 200

        stale_tr = TranscriptionFrame(text="pre-cancel speech", user_id="u", timestamp="")
        stale_tr.id = 150
        await llm.process_frame(stale_tr, FrameDirection.DOWNSTREAM)
        assert llm.stale_transcripts_dropped == 1
        # TranscriptionFrame passes through, but no LLM TextFrame reply is generated
        assert not any(
            isinstance(f, TextFrame) and not isinstance(f, TranscriptionFrame)
            for f in pushed
        )

    asyncio.run(run())


def test_cycle614_local_llm_end_frame_resets_and_wakes_blocked_queue():
    """EndFrame must advance cut_below_id, wake any blocked _generate queue immediately,
    and drop subsequent stale TranscriptionFrames (including float TURN_SRC_KEY)."""
    import threading
    from unittest.mock import patch
    from pipecat.frames.frames import EndFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def run():
        llm = LocalLLM(max_tokens=16)
        pushed = []
        entered_worker = threading.Event()
        release_worker = threading.Event()

        class _SlowLLM:
            def reset(self): pass
            def set_cache(self, _): pass
            def create_chat_completion(self, **kwargs):
                entered_worker.set()
                release_worker.wait(timeout=2.0)
                yield {"choices": [{"delta": {"content": "late token."}}]}

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        llm.push_frame = _capture  # type: ignore[method-assign]
        with patch("local_llm.load_llm", return_value=_SlowLLM()):
            t1 = TranscriptionFrame(text="hello world", user_id="u", timestamp="0")
            await llm.process_frame(t1, FrameDirection.DOWNSTREAM)
            assert await asyncio.to_thread(entered_worker.wait, 2.0)
            end = EndFrame()
            await llm.process_frame(end, FrameDirection.DOWNSTREAM)
            # Blocked _generate must wake and finish immediately without waiting for release_worker.
            await asyncio.wait_for(asyncio.gather(*list(llm._tasks), return_exceptions=True), timeout=0.5)
            release_worker.set()

        assert llm.cut_below_id >= end.id
        assert llm.cancelled == 1
        assert not any(
            isinstance(f, TextFrame) and not isinstance(f, TranscriptionFrame) for f in pushed
        )

        # Stale TranscriptionFrame with float TURN_SRC_KEY < cut_below_id must be dropped.
        stale = TranscriptionFrame(text="stale float src", user_id="u", timestamp="1")
        stale.metadata[TURN_SRC_KEY] = float(end.id - 1)
        await llm.process_frame(stale, FrameDirection.DOWNSTREAM)
        assert llm.stale_transcripts_dropped == 1
        await llm.cleanup()

    asyncio.run(run())


def test_cycle640_local_llm_rejects_negative_cut_id_and_wakes_superseded_queues(monkeypatch):
    """Cycle 640: _valid_cut_id rejects negatives; superseding TranscriptionFrame wakes old _generate queues immediately."""
    import local_llm
    from pipecat.processors.frame_processor import FrameDirection

    assert local_llm._valid_cut_id(-1) is None
    assert local_llm._valid_cut_id(-3.5) is None
    assert local_llm._valid_cut_id(0) == 0
    assert local_llm._valid_cut_id(42) == 42

    class _FastLLM:
        def create_chat_completion(self, messages, max_tokens, stream, temperature):
            yield {"choices": [{"delta": {"content": "second reply."}}]}

    monkeypatch.setattr(local_llm, "load_llm", lambda _p=None: _FastLLM())

    async def _run():
        llm = LocalLLM()
        out = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            out.append(frame)

        llm.push_frame = _capture
        # Simulate an older _generate coroutine blocked on q.get()
        stale_q: asyncio.Queue = asyncio.Queue()
        llm._queues.add(stale_q)

        # Negative TURN_SRC_KEY must be ignored (fallback to valid frame.id)
        tf = TranscriptionFrame(text="hello", user_id="u", timestamp="0")
        tf.metadata[TURN_SRC_KEY] = -99
        await llm.process_frame(tf, FrameDirection.DOWNSTREAM)
        # Superseding TranscriptionFrame must wake stale_q immediately with None sentinel
        assert stale_q.get_nowait() is None
        if llm._task is not None:
            await llm._task
        replies = [f for f in out if isinstance(f, TextFrame) and not isinstance(f, TranscriptionFrame)]
        assert len(replies) == 1
        assert replies[0].metadata.get(TURN_SRC_KEY) == tf.id
        await llm.cleanup()

    asyncio.run(_run())


def test_cycle680_local_llm_closes_stream_on_bargein_records_single_clause_and_guards_direction(monkeypatch):
    """Cycle 680: close generator on barge-in, record first_clause_ms on short unpunctuated reply, ignore UPSTREAM transcripts."""
    import threading
    import local_llm
    from pipecat.frames.frames import InterruptionFrame
    from pipecat.processors.frame_processor import FrameDirection

    closed = threading.Event()
    first_sent = threading.Event()

    class _BargeInLLM:
        def create_chat_completion(self, messages, max_tokens, stream, temperature):
            def _gen():
                try:
                    yield {"choices": [{"delta": {"content": "hello"}}]}
                    first_sent.set()
                    for _ in range(50):
                        yield {"choices": [{"delta": {"content": " word"}}]}
                finally:
                    closed.set()
            return _gen()

    class _ShortLLM:
        def create_chat_completion(self, messages, max_tokens, stream, temperature):
            yield {"choices": [{"delta": {"content": "Sure thing"}}]}

    async def _run():
        # 1. Upstream TranscriptionFrame must pass through without generating
        monkeypatch.setattr(local_llm, "load_llm", lambda _p=None: _ShortLLM())
        llm = LocalLLM()
        out = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            out.append((frame, direction))

        llm.push_frame = _capture
        up_tf = TranscriptionFrame(text="ignored upstream", user_id="u", timestamp="0")
        await llm.process_frame(up_tf, FrameDirection.UPSTREAM)
        assert llm._task is None
        assert len(out) == 1 and out[0] == (up_tf, FrameDirection.UPSTREAM)

        # 2. Short unpunctuated reply (< CLAUSE_WORDS) still records first_clause_ms
        out.clear()
        dn_tf = TranscriptionFrame(text="short", user_id="u", timestamp="1")
        await llm.process_frame(dn_tf, FrameDirection.DOWNSTREAM)
        if llm._task is not None:
            await llm._task
        assert len(llm.first_clause_ms) == 1 and llm.first_clause_ms[0] >= 0.0
        assert llm.replies == ["Sure thing"]
        await llm.cleanup()

        # 3. Barge-in closes the underlying stream generator deterministically
        monkeypatch.setattr(local_llm, "load_llm", lambda _p=None: _BargeInLLM())
        llm2 = LocalLLM()
        llm2.push_frame = _capture
        tf2 = TranscriptionFrame(text="long reply", user_id="u", timestamp="2")
        await llm2.process_frame(tf2, FrameDirection.DOWNSTREAM)
        await asyncio.to_thread(first_sent.wait, 2.0)
        await llm2.process_frame(InterruptionFrame(), FrameDirection.UPSTREAM)
        if llm2._task is not None:
            await llm2._task
        assert await asyncio.to_thread(closed.wait, 2.0)
        await llm2.cleanup()

    asyncio.run(_run())


def test_cycle715_local_llm_bounds_generated_text_and_isolates_stream_close_error(monkeypatch):
    """Cycle 715: LocalLLM clamps runaway token generation to _MAX_TEXT_CHARS and isolates stream.close() exceptions."""
    import local_llm
    from pipecat.processors.frame_processor import FrameDirection

    class _RunawayClosingLLM:
        def create_chat_completion(self, messages, max_tokens, stream, temperature):
            class _BadStream:
                def __init__(self):
                    self.n = 0

                def __iter__(self):
                    return self

                def __next__(self):
                    self.n += 1
                    if self.n > 10:
                        raise StopIteration
                    return {"choices": [{"delta": {"content": "a" * 10_000}}]}

                def close(self):
                    raise RuntimeError("close boom")

            return _BadStream()

    async def _run():
        monkeypatch.setattr(local_llm, "load_llm", lambda _p=None: _RunawayClosingLLM())
        llm = LocalLLM()
        out = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            out.append(frame)

        llm.push_frame = _capture
        tf = TranscriptionFrame(text="x" * (local_llm._MAX_TEXT_CHARS + 500), user_id="u", timestamp="0")
        await llm.process_frame(tf, FrameDirection.DOWNSTREAM)
        if llm._task is not None:
            await llm._task
        replies = [f.text[len(local_llm.PREFIX):] for f in out if isinstance(f, TextFrame) and f.text.startswith(local_llm.PREFIX)]
        assert replies, "expected bounded reply frames"
        assert sum(len(r) for r in replies) <= local_llm._MAX_TEXT_CHARS
        assert len(llm.replies) == 1 and len(llm.replies[0]) <= local_llm._MAX_TEXT_CHARS
        assert llm.errors == 1, "throwing stream.close() must increment errors without crashing worker"
        await llm.cleanup()

    asyncio.run(_run())


def test_cycle727_local_llm_mapping_metadata_and_bounded_cut_id(monkeypatch):
    """Cycle 727: LocalLLM accepts MappingProxyType metadata/chunks and bounds _valid_cut_id to sys.maxsize."""
    import sys
    from types import MappingProxyType
    import local_llm
    from pipecat.frames.frames import InterruptionFrame, TextFrame, TranscriptionFrame
    from pipecat.processors.frame_processor import FrameDirection

    assert local_llm._valid_cut_id(sys.maxsize) == sys.maxsize
    assert local_llm._valid_cut_id(sys.maxsize + 1) is None
    assert local_llm._valid_cut_id(float(sys.maxsize) * 2.0) is None

    class _MappingChunkLLM:
        def create_chat_completion(self, messages, max_tokens, stream, temperature):
            yield MappingProxyType({
                "choices": [MappingProxyType({"delta": MappingProxyType({"content": "Mapping reply."})})]
            })

    monkeypatch.setattr(local_llm, "load_llm", lambda _p=None: _MappingChunkLLM())

    async def _run():
        llm = LocalLLM()
        out = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            out.append(frame)

        llm.push_frame = _capture

        # Oversized InterruptionFrame.id must not poison cut_below_id
        bad_intr = InterruptionFrame()
        bad_intr.id = sys.maxsize + 7
        await llm.process_frame(bad_intr, FrameDirection.DOWNSTREAM)
        assert llm.cut_below_id == 0

        intr = InterruptionFrame()
        intr.id = 10
        await llm.process_frame(intr, FrameDirection.DOWNSTREAM)
        assert llm.cut_below_id == 10

        # Stale TranscriptionFrame with MappingProxyType metadata (src=4 < 10) must be dropped
        stale = TranscriptionFrame(text="old question", user_id="u", timestamp="")
        stale.id = 50
        stale.metadata = MappingProxyType({local_llm.TURN_SRC_KEY: 4})
        await llm.process_frame(stale, FrameDirection.DOWNSTREAM)
        assert llm._task is None
        assert not [f for f in out if isinstance(f, TextFrame) and not isinstance(f, TranscriptionFrame)]

        # Fresh TranscriptionFrame with MappingProxyType metadata (src=15 >= 10) must stream reply
        fresh = TranscriptionFrame(text="new question", user_id="u", timestamp="")
        fresh.id = 60
        fresh.metadata = MappingProxyType({local_llm.TURN_SRC_KEY: 15})
        await llm.process_frame(fresh, FrameDirection.DOWNSTREAM)
        if llm._task is not None:
            await llm._task
        replies = [f for f in out if isinstance(f, TextFrame) and not isinstance(f, TranscriptionFrame)]
        assert len(replies) == 1
        assert replies[0].text == "[whisper-llm] Mapping reply."
        assert replies[0].metadata.get(local_llm.TURN_SRC_KEY) == 15

    asyncio.run(_run())


def test_cycle741_local_llm_path_control_char_and_bounds_guards(monkeypatch):
    """Cycle 741: _resolve_model_path rejects bytes/control-chars/overlong paths; model_available returns False."""
    import local_llm

    for bad in (
        b"/tmp/model.gguf",
        bytearray(b"/tmp/model.gguf"),
        "/tmp/model\x00.gguf",
        "/tmp/model\r.gguf",
        Path("/tmp/model\x07.gguf"),
        "/tmp/" + "m" * 4100 + ".gguf",
    ):
        with pytest.raises(ValueError):
            local_llm._resolve_model_path(bad)
        assert local_llm.model_available(bad) is False

    monkeypatch.setenv("VS_LLM_GGUF", "/tmp/env\n.gguf")
    with pytest.raises(ValueError):
        local_llm._resolve_model_path()
    assert local_llm.model_available() is False
