"""Cycle 911: grace_ms=0 hold mode merges a comma-pause split (c910 3g_to_wifi C r3 event order)."""
import asyncio
import sys
from pathlib import Path

_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))

from pipecat.frames.frames import (TranscriptionFrame, VADUserStartedSpeakingFrame,  # noqa: E402
                                   VADUserStoppedSpeakingFrame)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor  # noqa: E402

from turn_gate import TurnGate  # noqa: E402

D = FrameDirection.DOWNSTREAM


async def _noop(self, frame, direction):
    return None


def _run(events, monkeypatch):
    monkeypatch.setattr(FrameProcessor, "process_frame", _noop)
    g = TurnGate(grace_ms=0)
    out = []

    async def push(frame, direction=D):
        out.append(frame)
    g.push_frame = push

    async def go():
        for ev in events:
            await g.process_frame(ev, D)
            await asyncio.sleep(0)
        await asyncio.sleep(0.02)
    asyncio.run(go())
    return g, [f.text for f in out if isinstance(f, TranscriptionFrame)]


def test_c911_split_final_after_restart_is_merged(monkeypatch):
    # C r3: stop at the comma, speech restarts BEFORE the STT final for the fragment arrives.
    g, texts = _run([VADUserStartedSpeakingFrame(), VADUserStoppedSpeakingFrame(), VADUserStartedSpeakingFrame(),
                     TranscriptionFrame(text="and so much", user_id="u", timestamp=""),
                     VADUserStoppedSpeakingFrame(),
                     TranscriptionFrame(text="My fellow America.", user_id="u", timestamp="")], monkeypatch)
    assert texts == ["and so much My fellow America."] and g.merged_turns == 1 and g.released == 1


def test_c911_quiet_final_released_without_hold(monkeypatch):
    g, texts = _run([VADUserStartedSpeakingFrame(), VADUserStoppedSpeakingFrame(),
                     TranscriptionFrame(text="What is the weather like in Lagos?", user_id="u", timestamp="")], monkeypatch)
    assert texts == ["What is the weather like in Lagos?"] and g.merged_turns == 0
