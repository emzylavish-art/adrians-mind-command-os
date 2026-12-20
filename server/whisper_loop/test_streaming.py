"""whisper_loop streaming checks via pipecat.tests.utils.run_test (in-process, no audio, no network).

Verifies transcripts reach Speak State (stt.partial/stt.final) and the reply starts on a
stable partial BEFORE stt.final (early start, no intermediate write).
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

_HERE = Path(__file__).resolve().parent
for p in (_HERE, _HERE.parent / "speak_state"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from pipecat.frames.frames import (  # noqa: E402
    InterimTranscriptionFrame, InterruptionFrame, TextFrame, TranscriptionFrame,
    VADUserStartedSpeakingFrame,
)
from pipecat.pipeline.pipeline import Pipeline  # noqa: E402
from pipecat.tests.utils import SleepFrame, run_test  # noqa: E402

from loop import TURN_SRC_KEY, StubLLM, StubTTS  # noqa: E402
from speak_state_bridge import SpeakStateBridge  # noqa: E402


def _ts():
    return "2026-11-09T00:00:00Z"


def _run(frames, with_tts=False):
    events: list[dict] = []
    tts = StubTTS()
    pipe = Pipeline([StubLLM(), tts, SpeakStateBridge(emit=events.append, mode="whisper_loop")])
    down, _ = asyncio.run(run_test(pipe, frames_to_send=frames))
    return (events, list(down), tts) if with_tts else (events, list(down))


def _is_reply(f):
    return type(f) is TextFrame


def test_early_start_before_final_and_transcripts_pass_through():
    events, down = _run([
        InterimTranscriptionFrame(text="turn", user_id="u", timestamp=_ts()),
        InterimTranscriptionFrame(text="turn the lights", user_id="u", timestamp=_ts()),
        TranscriptionFrame(text="turn the lights off", user_id="u", timestamp=_ts()),
    ])
    types = [e["type"] for e in events]
    assert types.count("stt.partial") == 2 and types.count("stt.final") == 1
    order = [("reply" if _is_reply(f) else type(f).__name__) for f in down
             if _is_reply(f) or isinstance(f, (InterimTranscriptionFrame, TranscriptionFrame))]
    assert order == ["InterimTranscriptionFrame", "InterimTranscriptionFrame", "reply", "TranscriptionFrame"]


def test_short_utterance_replies_on_final_once():
    _, down = _run([
        InterimTranscriptionFrame(text="stop", user_id="u", timestamp=_ts()),
        TranscriptionFrame(text="stop", user_id="u", timestamp=_ts()),
    ])
    replies = [f for f in down if _is_reply(f)]
    assert len(replies) == 1 and replies[0].text == "[whisper-llm] stop"


def test_interrupt_during_early_start_drops_stale_reply():
    # Early-start reply is queued from a partial; a same-instant barge-in must drop it.
    _, down, tts = _run([
        InterimTranscriptionFrame(text="tell me a long story", user_id="u", timestamp=_ts()),
        InterruptionFrame(),
    ], with_tts=True)
    # The stale reply is dropped at StubLLM (never generated) or at StubTTS; either way none plays.
    assert tts.speaking is False
    assert not any(_is_reply(f) for f in down)


def test_new_turn_after_interrupt_speaks():
    _, down, tts = _run([
        InterimTranscriptionFrame(text="tell me a long story", user_id="u", timestamp=_ts()),
        InterruptionFrame(),
        SleepFrame(sleep=0.05),
        TranscriptionFrame(text="no stop", user_id="u", timestamp=_ts()),
    ], with_tts=True)
    replies = [f.text for f in down if _is_reply(f)]
    assert tts.speaking is True and replies == ["[whisper-llm] no stop"]


def test_stale_final_after_interruption_or_vad_does_not_reply():
    # Regression: previously whisper_loop.StubLLM checked cut_below_id only on
    # InterimTranscriptionFrame, so a stale TranscriptionFrame overtaken by
    # InterruptionFrame or VADUserStartedSpeakingFrame still emitted a reply.
    for cut_cls in (InterruptionFrame, VADUserStartedSpeakingFrame):
        events: list[dict] = []
        llm = StubLLM()
        tts = StubTTS()
        pipe = Pipeline([llm, tts, SpeakStateBridge(emit=events.append, mode="whisper_loop")])
        down, _ = asyncio.run(run_test(pipe, frames_to_send=[
            TranscriptionFrame(text="stale turn", user_id="u", timestamp=_ts()),
            cut_cls(),
        ]))
        assert llm.dropped_turns == 1
        assert tts.speaking is False
        assert not any(_is_reply(f) for f in down)


def test_whisper_stub_tts_drops_stale_reply_and_stops_on_vad_user_started():
    stale_src = TranscriptionFrame(text="old turn", user_id="u", timestamp=_ts())
    stale_reply = TextFrame(text="[whisper-llm] old turn")
    stale_reply.metadata[TURN_SRC_KEY] = stale_src.id
    live_reply = TextFrame(text="[whisper-llm] active turn")
    live_reply.metadata[TURN_SRC_KEY] = stale_src.id

    tts = StubTTS()
    pipe = Pipeline([tts])
    down, _ = asyncio.run(run_test(pipe, frames_to_send=[
        live_reply,
        SleepFrame(sleep=0.05),
        VADUserStartedSpeakingFrame(),
        SleepFrame(sleep=0.02),
        stale_reply,
    ]))
    assert tts.speaking is False
    assert tts.vad_dropped == 1
    assert tts.dropped_replies == 1
    assert [f.text for f in down if _is_reply(f)] == ["[whisper-llm] active turn"]


def test_whisper_stub_llm_reset_clears_early_src_and_advances_watermark():
    llm = StubLLM()
    llm.early_src_id = 42
    llm.reset(cut_below_id=100)
    assert llm.early_src_id is None
    assert llm.cut_below_id == 100


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for t in tests:
        t()
        print("PASS", t.__name__)
    print(f"{len(tests)} passed")
