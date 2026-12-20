"""pipecat pipeline frame-level checks via pipecat.tests.utils.run_test (no audio, no network)."""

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

from pipeline import TURN_SRC_KEY, StubLLM, StubTTS  # noqa: E402
from speak_state_bridge import SpeakStateBridge  # noqa: E402

TS = "2026-11-09T00:00:00Z"


def _run(frames, with_llm=False):
    events: list[dict] = []
    llm = StubLLM()
    tts = StubTTS()
    pipe = Pipeline([llm, tts, SpeakStateBridge(emit=events.append, mode="pipecat")])
    down, _ = asyncio.run(run_test(pipe, frames_to_send=frames))
    return (events, list(down), tts, llm) if with_llm else (events, list(down), tts)


def test_transcripts_reach_speak_state_and_reply_after_final():
    events, down, tts = _run([
        InterimTranscriptionFrame(text="what time", user_id="u", timestamp=TS),
        TranscriptionFrame(text="what time is it", user_id="u", timestamp=TS),
    ])
    types = [e["type"] for e in events]
    assert types[0] == "pipeline.mode"
    assert types.count("stt.partial") == 1 and types.count("stt.final") == 1
    seq = ["reply" if type(f) is TextFrame else type(f).__name__ for f in down
           if isinstance(f, TextFrame)]
    assert seq == ["InterimTranscriptionFrame", "TranscriptionFrame", "reply"]
    assert tts.speaking is True


def test_partial_alone_does_not_speak():
    _, down, tts = _run([InterimTranscriptionFrame(text="what", user_id="u", timestamp=TS)])
    assert not any(type(f) is TextFrame for f in down)
    assert tts.speaking is False


def test_interruption_stops_tts():
    # InterruptionFrame is a SystemFrame and jumps the queue, so let the reply land first
    # (as in a real turn, where the user interrupts while TTS is already speaking).
    _, _, tts = _run([
        TranscriptionFrame(text="tell me a story", user_id="u", timestamp=TS),
        SleepFrame(sleep=0.05),
        InterruptionFrame(),
    ])
    assert tts.speaking is False


def test_same_instant_interruption_drops_stale_reply():
    # InterruptionFrame jumps the queue; StubLLM drops the stale transcript before
    # generating (or StubTTS drops a queued reply) so no stale reply plays.
    _, down, tts, llm = _run([
        TranscriptionFrame(text="tell me a story", user_id="u", timestamp=TS),
        InterruptionFrame(),
    ], with_llm=True)
    assert tts.speaking is False
    assert llm.dropped_turns + tts.dropped_replies == 1
    assert not any(type(f) is TextFrame for f in down)


def test_new_turn_after_interruption_still_speaks():
    _, _, tts, llm = _run([
        TranscriptionFrame(text="tell me a story", user_id="u", timestamp=TS),
        InterruptionFrame(),
        SleepFrame(sleep=0.05),
        TranscriptionFrame(text="actually what time is it", user_id="u", timestamp=TS),
    ], with_llm=True)
    assert tts.speaking is True and llm.dropped_turns + tts.dropped_replies == 1


def test_vad_user_started_drops_stale_pre_vad_transcript_and_reply():
    # VADUserStartedSpeakingFrame is a SystemFrame: overtakes a queued TranscriptionFrame
    # at StubLLM (preventing pre-TTS talk-over) while Turn 2 after VAD still speaks.
    _, down, tts, llm = _run([
        TranscriptionFrame(text="tell me a story", user_id="u", timestamp=TS),
        VADUserStartedSpeakingFrame(),
        SleepFrame(sleep=0.05),
        TranscriptionFrame(text="what time is it", user_id="u", timestamp=TS),
    ], with_llm=True)
    replies = [f.text for f in down if type(f) is TextFrame]
    assert llm.dropped_turns == 1
    assert replies == ["[stub-llm] what time is it"]
    assert tts.speaking is True


def test_stub_tts_stops_and_drops_stale_reply_on_vad_user_started():
    # Direct StubTTS check: active speech stops on VADUserStartedSpeakingFrame (vad_dropped=1)
    # and a stale pre-VAD reply TextFrame arriving afterward is dropped (dropped_replies=1).
    stale_src = TranscriptionFrame(text="old turn", user_id="u", timestamp=TS)
    stale_reply = TextFrame(text="[stub-llm] old turn")
    stale_reply.metadata[TURN_SRC_KEY] = stale_src.id
    live_reply = TextFrame(text="[stub-llm] active turn")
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
    emitted_replies = [f.text for f in down if type(f) is TextFrame]
    assert emitted_replies == ["[stub-llm] active turn"]


def test_stub_llm_and_tts_reset_clears_state():
    llm = StubLLM()
    tts = StubTTS()
    tts.speaking = True
    llm.reset(cut_below_id=500)
    tts.reset(cut_below_id=500)
    assert llm.cut_below_id == 500
    assert tts.speaking is False and tts.cut_below_id == 500

if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for t in tests:
        t()
        print("PASS", t.__name__)
    print(f"{len(tests)} passed")
