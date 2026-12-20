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

from pipecat.frames.frames import InterruptionFrame, TextFrame, TranscriptionFrame  # noqa: E402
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
