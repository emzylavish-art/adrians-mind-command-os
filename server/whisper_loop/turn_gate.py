"""Turn gate (opt-in, VS_TURN_GRACE_MS=<ms>): sits between STT and LLM.

A final TranscriptionFrame is held for a short grace window. If the user is already speaking
again when it arrives (STT can finish after the VAD start), or starts inside the window, the held text is kept and merged with the next
final, so a mid-sentence VAD stop does not get its own reply. If the window passes quietly,
the (merged) transcript goes on to the LLM. Costs up to grace ms of voice-to-voice latency.
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timezone

from pipecat.frames.frames import (Frame, TranscriptionFrame, VADUserStartedSpeakingFrame,
                                   VADUserStoppedSpeakingFrame)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor


class TurnGate(FrameProcessor):
    def __init__(self, grace_ms: float, **kwargs):
        super().__init__(**kwargs)
        self.grace_ms = grace_ms
        self._held: list[str] = []
        self._user_id = ""
        self._timer: asyncio.Task | None = None
        self.merged_turns = 0     # finals folded into a later one
        self.released = 0
        self._speaking = False    # VAD says the user is talking right now

    def _cancel_timer(self) -> None:
        if self._timer is not None and not self._timer.done():
            self._timer.cancel()
        self._timer = None

    async def _release_after(self, direction: FrameDirection) -> None:
        try:
            await asyncio.sleep(self.grace_ms / 1000.0)
        except asyncio.CancelledError:
            return
        self._timer = None
        await self._flush(direction)

    async def _flush(self, direction: FrameDirection) -> None:
        if not self._held:
            return
        text = " ".join(t.strip() for t in self._held if t.strip())
        self._held = []
        self.released += 1
        await self.push_frame(TranscriptionFrame(text=text, user_id=self._user_id,
                                                 timestamp=datetime.now(timezone.utc).isoformat()), direction)

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, TranscriptionFrame) and direction == FrameDirection.DOWNSTREAM:
            if self._held:
                self.merged_turns += 1
            self._held.append(frame.text)
            self._user_id = frame.user_id
            self._cancel_timer()
            if not self._speaking:  # STT finishes after VAD start if speech already resumed
                self._timer = asyncio.create_task(self._release_after(direction))
            return
        if isinstance(frame, VADUserStartedSpeakingFrame):
            self._speaking = True
            if self._held:
                self._cancel_timer()  # speech resumed: keep holding until the next final
        elif isinstance(frame, VADUserStoppedSpeakingFrame):
            self._speaking = False
            if self._held and self._timer is None:  # release even if this turn's STT is empty
                self._timer = asyncio.create_task(self._release_after(direction))
        await self.push_frame(frame, direction)

    async def cleanup(self):
        self._cancel_timer()
        await super().cleanup()
