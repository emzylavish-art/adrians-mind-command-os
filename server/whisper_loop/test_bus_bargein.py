"""Speak State bus bargein -> running whisper-loop pipeline (run_test, in-process, no audio)."""

from __future__ import annotations

import asyncio
import sys
from dataclasses import dataclass, field
from pathlib import Path

_HERE = Path(__file__).resolve().parent
for p in (_HERE, _HERE.parent / "speak_state"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from pipecat.frames.frames import DataFrame, TextFrame, TranscriptionFrame  # noqa: E402
from pipecat.pipeline.pipeline import Pipeline  # noqa: E402
from pipecat.processors.frame_processor import FrameProcessor  # noqa: E402
from pipecat.tests.utils import SleepFrame, run_test  # noqa: E402

from loop import StubLLM, StubTTS  # noqa: E402
from speak_state_bridge import SpeakStateBridge  # noqa: E402

TS = "2026-11-09T00:00:00Z"


@dataclass
class BusEvent(DataFrame):
    """Test-only carrier: delivers a Speak State bus event to the bridge in-pipeline."""
    event: dict = field(default_factory=dict)


@dataclass
class SayLater(DataFrame):
    """Test-only: the head mints a fresh TranscriptionFrame when this arrives, so its
    frame id is newer than the bus interruption (as a real post-barge-in utterance is)."""
    text: str = ""


class Head(FrameProcessor):
    async def process_frame(self, frame, direction):
        await super().process_frame(frame, direction)
        if isinstance(frame, SayLater):
            await self.push_frame(TranscriptionFrame(text=frame.text, user_id="u", timestamp=TS))
            return
        await self.push_frame(frame, direction)


class BusBridge(SpeakStateBridge):
    def __init__(self, **kw):
        super().__init__(**kw)
        self.interrupted = 0

    async def process_frame(self, frame, direction):
        if isinstance(frame, BusEvent):
            await super(SpeakStateBridge, self).process_frame(frame, direction)
            if await self.handle_speak_event(frame.event):
                self.interrupted += 1
            return
        await super().process_frame(frame, direction)


def test_bus_bargein_stops_tts_and_next_turn_speaks():
    tts = StubTTS()
    bridge = BusBridge(emit=lambda e: None, mode="whisper_loop")
    frames = [
        TranscriptionFrame(text="tell me a story", user_id="u", timestamp=TS),
        SleepFrame(sleep=0.05),
        BusEvent(event={"type": "bargein", "source": "vad"}),
        SleepFrame(sleep=0.05),
    ]
    asyncio.run(run_test(Pipeline([StubLLM(), tts, bridge]), frames_to_send=frames))
    assert bridge.interrupted == 1 and tts.speaking is False

    tts2 = StubTTS()
    bridge2 = BusBridge(emit=lambda e: None, mode="whisper_loop")
    frames2 = frames + [SayLater(text="what time is it"), SleepFrame(sleep=0.05)]
    down, _ = asyncio.run(run_test(Pipeline([Head(), StubLLM(), tts2, bridge2]), frames_to_send=frames2))
    assert bridge2.interrupted == 1 and tts2.speaking is True
    assert [f.text for f in down if type(f) is TextFrame][-1] == "[whisper-llm] what time is it"


if __name__ == "__main__":
    test_bus_bargein_stops_tts_and_next_turn_speaks()
    print("1 passed")
