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
)
from pipecat.pipeline.pipeline import Pipeline  # noqa: E402
from pipecat.tests.utils import SleepFrame, run_test  # noqa: E402

from pipeline import StubLLM, StubTTS  # noqa: E402
from speak_state_bridge import SpeakStateBridge  # noqa: E402

TS = "2026-11-09T00:00:00Z"


def _run(frames):
    events: list[dict] = []
    tts = StubTTS()
    pipe = Pipeline([StubLLM(), tts, SpeakStateBridge(emit=events.append, mode="pipecat")])
    down, _ = asyncio.run(run_test(pipe, frames_to_send=frames))
    return events, list(down), tts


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
    # InterruptionFrame jumps the queue; StubTTS cancels by turn so the queued reply
    # for the interrupted transcript is dropped instead of starting late.
    _, down, tts = _run([
        TranscriptionFrame(text="tell me a story", user_id="u", timestamp=TS),
        InterruptionFrame(),
    ])
    assert tts.speaking is False
    assert tts.dropped_replies == 1
    assert not any(type(f) is TextFrame for f in down)


def test_new_turn_after_interruption_still_speaks():
    _, _, tts = _run([
        TranscriptionFrame(text="tell me a story", user_id="u", timestamp=TS),
        InterruptionFrame(),
        SleepFrame(sleep=0.05),
        TranscriptionFrame(text="actually what time is it", user_id="u", timestamp=TS),
    ])
    assert tts.speaking is True and tts.dropped_replies == 1

if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for t in tests:
        t()
        print("PASS", t.__name__)
    print(f"{len(tests)} passed")
