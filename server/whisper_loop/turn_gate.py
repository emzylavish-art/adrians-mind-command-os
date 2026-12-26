"""Turn gate (opt-in, VS_TURN_GRACE_MS=<ms>): sits between STT and LLM.

A final TranscriptionFrame is held for a short grace window. If the user is already speaking
again when it arrives (STT can finish after the VAD start), or starts inside the window, the held text is kept and merged with the next
final, so a mid-sentence VAD stop does not get its own reply. If the window passes quietly,
the (merged) transcript goes on to the LLM. Costs up to grace ms of voice-to-voice latency.

mode="cancel" (VS_TURN_MODE=cancel): release a final at once (no added latency); if the user
resumes within grace ms after that, push an InterruptionFrame (the LLM and TTS cancel that
reply by turn id) and keep the released text to merge with the next final.
"""
from __future__ import annotations

import asyncio
from collections.abc import Mapping
from datetime import datetime, timezone
import math
import sys

from pipecat.frames.frames import (CancelFrame, EndFrame, Frame, InterruptionFrame, TranscriptionFrame,
                                   VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor


def _finite_nonneg(value: object, default: float, hi: float | None = 60_000.0) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return default
    try:
        f = float(value)
    except OverflowError:
        return default
    if not math.isfinite(f) or f < 0.0:
        return default
    if hi is not None and f > hi:
        return hi
    return f


DEFAULT_MAX_EVENTS = 1024
_MAX_EVENTS_CAP = 10_000
_MAX_TEXT_CHARS = 32_768
_MAX_USER_ID_CHARS = 256
_MAX_HELD_ITEMS = 64
_MAX_EVENT_TEXT_CHARS = 256
TURN_SRC_KEY = "vs_turn_src_id"


def _has_control_chars(s: str) -> bool:
    return any(ord(ch) < 32 or ord(ch) == 127 for ch in s)


def _valid_src_id(value: object) -> int | float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if 0 < value <= sys.maxsize else None
    if isinstance(value, float):
        return value if math.isfinite(value) and 0 < value <= sys.maxsize else None
    return None


def _extract_src_id(frame: Frame) -> int | float | None:
    meta = getattr(frame, "metadata", None)
    if isinstance(meta, Mapping):
        src = _valid_src_id(meta.get(TURN_SRC_KEY))
        if src is not None:
            return src
    return _valid_src_id(getattr(frame, "id", None))


class TurnGate(FrameProcessor):
    def __init__(
        self,
        grace_ms: float,
        mode: str = "hold",
        revoke_ms: float | None = None,
        max_events: int = DEFAULT_MAX_EVENTS,
        **kwargs,
    ):
        super().__init__(**kwargs)
        if isinstance(max_events, bool) or not isinstance(max_events, int) or max_events < 1:
            raise ValueError(f"max_events must be a positive int, got {max_events!r}")
        self.max_events = min(max_events, _MAX_EVENTS_CAP)
        self.grace_ms = _finite_nonneg(grace_ms, 0.0)
        # cancel mode: how long after a release a VAD start still revokes it (defaults to grace_ms)
        self.revoke_ms = self.grace_ms if revoke_ms is None else _finite_nonneg(revoke_ms, self.grace_ms)
        raw_mode = mode.strip().lower() if isinstance(mode, str) else "hold"
        self.mode = raw_mode if raw_mode in ("hold", "cancel") else "hold"
        self._sent: list[str] = []          # cancel mode: last released text, still revocable
        self._sent_src_id: int | float | None = None
        self._sent_t = 0.0
        self.cancelled_replies = 0
        self.events: list[tuple[float, str]] = []  # (loop time, what) for probes
        self._held: list[str] = []
        self._held_src_id: int | float | None = None
        self._user_id = ""
        self._timer: asyncio.Task | None = None
        self.merged_turns = 0     # finals folded into a later one
        self.released = 0
        self.errors = 0
        self._speaking = False    # VAD says the user is talking right now
        self._reset_gen = 0       # bumped on reset() so stale grace timers never flush

    def _cancel_timer(self) -> None:
        if self._timer is not None and not self._timer.done():
            self._timer.cancel()
        self._timer = None

    def reset(self) -> None:
        """Clear per-session held/revocable turns, cancel grace timer, and reset speaking state."""
        self._reset_gen += 1
        self._cancel_timer()
        self._held = []
        self._held_src_id = None
        self._sent = []
        self._sent_src_id = None
        self._sent_t = 0.0
        self._user_id = ""
        self._speaking = False

    async def _release_after(self, direction: FrameDirection, gen: int | None = None) -> None:
        expected_gen = self._reset_gen if gen is None else gen
        try:
            await asyncio.sleep(self.grace_ms / 1000.0)
        except asyncio.CancelledError:
            return
        if self._timer is asyncio.current_task():
            self._timer = None
        if self._speaking or expected_gen != self._reset_gen:
            return
        try:
            await self._flush(direction)
        except Exception:
            self.errors += 1

    async def _flush(self, direction: FrameDirection) -> None:
        if not self._held:
            return
        text = " ".join(t.strip() for t in self._held if isinstance(t, str) and t.strip())
        if len(text) > _MAX_TEXT_CHARS:
            text = text[:_MAX_TEXT_CHARS].rstrip()
        if not text:
            self._held = []
            self._held_src_id = None
            return
        src_id = self._held_src_id
        if self.mode == "cancel":
            self._sent, self._sent_t = list(self._held), asyncio.get_running_loop().time()
            self._sent_src_id = src_id
        self._held = []
        self._held_src_id = None
        self.released += 1
        tf = TranscriptionFrame(text=text, user_id=self._user_id,
                                timestamp=datetime.now(timezone.utc).isoformat())
        if src_id is not None:
            tf.metadata[TURN_SRC_KEY] = src_id
        await self.push_frame(tf, direction)

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, (EndFrame, CancelFrame)):
            self.reset()
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, InterruptionFrame):
            meta = getattr(frame, "metadata", None)
            if isinstance(meta, Mapping) and meta.get("source") in ("disconnect", "mode_switch"):
                self.reset()
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, (TranscriptionFrame, VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame)):
            ev_text = getattr(frame, "text", "")
            ev_text_s = ev_text[:_MAX_EVENT_TEXT_CHARS] if isinstance(ev_text, str) else ""
            self.events.append((asyncio.get_running_loop().time(),
                                f"{type(frame).__name__}:{direction.name}:{ev_text_s}"))
            if len(self.events) > self.max_events:
                del self.events[:-self.max_events]
        if isinstance(frame, TranscriptionFrame) and direction == FrameDirection.DOWNSTREAM:
            clean_text = frame.text[:_MAX_TEXT_CHARS].strip() if isinstance(frame.text, str) else ""
            if not clean_text:
                return
            if self._held:
                self.merged_turns += 1
            self._held.append(clean_text)
            if len(self._held) > _MAX_HELD_ITEMS:
                del self._held[:-_MAX_HELD_ITEMS]
            src_id = _extract_src_id(frame)
            if src_id is not None:
                self._held_src_id = src_id if self._held_src_id is None else max(self._held_src_id, src_id)
            if isinstance(frame.user_id, str):
                uid = frame.user_id[:_MAX_USER_ID_CHARS]
                if not _has_control_chars(uid):
                    self._user_id = uid
            self._cancel_timer()
            if self.mode == "cancel":
                if not self._speaking:
                    await self._flush(direction)
                return
            if not self._speaking:  # STT finishes after VAD start if speech already resumed
                self._timer = asyncio.create_task(self._release_after(direction, self._reset_gen))
            return
        if isinstance(frame, VADUserStartedSpeakingFrame) and direction == FrameDirection.DOWNSTREAM:
            self._speaking = True
            dt = asyncio.get_running_loop().time() - self._sent_t
            revoke = (
                self.mode == "cancel"
                and bool(self._sent)
                and math.isfinite(dt)
                and 0.0 <= dt <= self.revoke_ms / 1000.0
            )
            sent = self._sent
            sent_src_id = self._sent_src_id
            self._sent = []
            self._sent_src_id = None
            if revoke:
                # Commit revocation state before awaiting push_frame so concurrent
                # disconnect/reset or interleaved frames cannot double-revoke or lose state.
                self.cancelled_replies += 1
                self.merged_turns += 1
                self._held = (sent + self._held)[-_MAX_HELD_ITEMS:]
                if sent_src_id is not None:
                    self._held_src_id = (
                        sent_src_id
                        if self._held_src_id is None
                        else max(self._held_src_id, sent_src_id)
                    )
                self._cancel_timer()
                await self.push_frame(InterruptionFrame(), direction)
            elif self._held:
                self._cancel_timer()  # speech resumed: keep holding until the next final
        elif isinstance(frame, VADUserStoppedSpeakingFrame) and direction == FrameDirection.DOWNSTREAM:
            self._speaking = False
            if self._held and self._timer is None:  # release even if this turn's STT is empty
                self._timer = asyncio.create_task(self._release_after(direction, self._reset_gen))
        await self.push_frame(frame, direction)

    async def cleanup(self):
        self.reset()
        await super().cleanup()
