"""Speak State bridge: Pipecat frames <-> Speak State bus events.

Contract source: src/lib/mind/voice/speak-state/events.ts on fleet/speak-state/audio
(PR #15 head 2f2339e). PipelineInbound = tts.start | tts.chunk_played | tts.end |
stt.partial | stt.final | pipeline.mode. PipelineMode = pipecat | whisper_loop |
xai_realtime. Speak State stamps session_id/ts_ms itself, so this bridge never sends them.

Outbound (pipeline -> Speak State): frame_to_inbound().
Inbound (Speak State -> pipeline): bargein events become InterruptionFrame.
Pure mapping, no network, no secrets.
"""

from __future__ import annotations

import math
import time
from collections.abc import Mapping
from typing import Any, Callable, Optional

from pipecat.frames.frames import (
    CancelFrame,
    EndFrame,
    Frame,
    InterimTranscriptionFrame,
    InterruptionFrame,
    TranscriptionFrame,
    TTSAudioRawFrame,
    TTSStartedFrame,
    TTSStoppedFrame,
)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor

PIPELINE_MODES = ("pipecat", "whisper_loop", "xai_realtime")
_MAX_UTTERANCE_ID_CHARS = 256
_MAX_TEXT_CHARS = 32_768
INBOUND_TYPES = (
    "tts.start",
    "tts.chunk_played",
    "tts.end",
    "stt.partial",
    "stt.final",
    "pipeline.mode",
)


def _to_finite_float(value: Any) -> Optional[float]:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        f = float(value)
    except OverflowError:
        return None
    return f if math.isfinite(f) else None


def _is_finite_number(value: Any) -> bool:
    return _to_finite_float(value) is not None


def _safe_clock(clock: Callable[[], float]) -> Optional[float]:
    try:
        now = clock()
    except Exception:
        return None
    return _to_finite_float(now)


def _frame_metadata(frame: Frame) -> Mapping[str, Any]:
    meta = getattr(frame, "metadata", None)
    return meta if isinstance(meta, Mapping) else {}


def _has_control_chars(value: str) -> bool:
    return any(ord(c) < 32 or ord(c) == 127 for c in value)


def mode_event(mode: str) -> dict[str, Any]:
    if not isinstance(mode, str) or mode not in PIPELINE_MODES:
        raise ValueError(f"pipeline.mode must be one of {PIPELINE_MODES}, got {mode!r}")
    return {"type": "pipeline.mode", "mode": mode}


class BridgeState:
    """Tracks utterance id and STT timing so events carry contract fields."""

    def __init__(self, clock: Callable[[], float] = time.monotonic):
        if not callable(clock):
            raise ValueError("clock must be callable")
        self.clock = clock
        self.utterance_seq = 0
        self.utterance_id: Optional[str] = None
        self.speech_end_t: Optional[float] = None  # set on vad.speech_end
        self.stale_bargeins = 0

    def mark_speech_end(self) -> None:
        self.speech_end_t = _safe_clock(self.clock)

    def reset(self) -> None:
        """Clear per-session utterance and STT timing state on client disconnect."""
        self.utterance_id = None
        self.speech_end_t = None

    def _stt_latency_ms(self) -> int:
        speech_end_t = _to_finite_float(self.speech_end_t)
        if speech_end_t is None:
            return 0
        now = _safe_clock(self.clock)
        if now is None:
            return 0
        delta_ms = (now - speech_end_t) * 1000.0
        if not math.isfinite(delta_ms) or delta_ms <= 0.0:
            return 0
        return int(delta_ms)

    def frame_to_inbound(self, frame: Frame) -> Optional[dict[str, Any]]:
        if isinstance(frame, (CancelFrame, EndFrame)):
            self.reset()
            return None
        if isinstance(frame, InterruptionFrame):
            if _frame_metadata(frame).get("source") == "disconnect":
                self.reset()
            else:
                self.utterance_id = None
            return None
        if isinstance(frame, TTSStartedFrame):
            self.utterance_seq += 1
            ctx = getattr(frame, "context_id", None)
            stripped = ctx.strip() if isinstance(ctx, str) else ""
            if stripped and len(stripped) <= _MAX_UTTERANCE_ID_CHARS and not _has_control_chars(ctx):
                self.utterance_id = stripped
            else:
                self.utterance_id = f"utt-{self.utterance_seq}"
            return {"type": "tts.start", "utterance_id": self.utterance_id}
        if isinstance(frame, TTSAudioRawFrame) and self.utterance_id:
            audio = getattr(frame, "audio", None)
            if isinstance(audio, memoryview):
                try:
                    if audio.nbytes == 0:
                        return None
                except ValueError:
                    return None
            elif not isinstance(audio, (bytes, bytearray)) or len(audio) == 0:
                return None
            return {"type": "tts.chunk_played", "utterance_id": self.utterance_id}
        if isinstance(frame, TTSStoppedFrame) and self.utterance_id:
            ev = {"type": "tts.end", "utterance_id": self.utterance_id}
            self.utterance_id = None
            return ev
        if isinstance(frame, InterimTranscriptionFrame):
            text = frame.text[:_MAX_TEXT_CHARS] if isinstance(frame.text, str) else ""
            return {"type": "stt.partial", "text": text, "latency_ms": self._stt_latency_ms()}
        if isinstance(frame, TranscriptionFrame):
            text = frame.text[:_MAX_TEXT_CHARS] if isinstance(frame.text, str) else ""
            latency_ms = self._stt_latency_ms()
            self.speech_end_t = None
            return {"type": "stt.final", "text": text, "latency_ms": latency_ms}
        return None

    def on_speak_event(self, event: Mapping[str, Any]) -> Optional[Frame]:
        """Speak State -> pipeline. bargein cancels TTS; speech_end starts the STT clock."""
        if not isinstance(event, Mapping):
            return None
        t = event.get("type")
        if t == "vad.speech_end":
            self.mark_speech_end()
            return None
        if t == "bargein":
            target = event.get("tts_utterance_id")
            if target is not None and (
                not isinstance(target, str)
                or _has_control_chars(target)
                or len(target.strip()) > _MAX_UTTERANCE_ID_CHARS
                or target.strip() != self.utterance_id
            ):
                # Stale barge-in for an utterance that already ended or was replaced:
                # ignore it so it cannot cut a newer reply.
                self.stale_bargeins += 1
                return None
            self.utterance_id = None
            return InterruptionFrame()
        return None


class SpeakStateBridge(FrameProcessor):
    """Pass-through tap that emits PipelineInbound events to a sink callback."""

    def __init__(
        self,
        emit: Callable[[dict[str, Any]], None],
        mode: str = "pipecat",
        clock: Callable[[], float] = time.monotonic,
        **kwargs,
    ):
        if not callable(emit):
            raise ValueError("emit must be callable")
        if not isinstance(mode, str) or mode not in PIPELINE_MODES:
            raise ValueError(f"pipeline.mode must be one of {PIPELINE_MODES}, got {mode!r}")
        if not callable(clock):
            raise ValueError("clock must be callable")
        super().__init__(**kwargs)
        self.emit = emit
        self.state = BridgeState(clock=clock)
        self.mode = mode
        self._announced = False
        self._reset_gen = 0
        self.emit_errors = 0

    def announce_mode(self) -> None:
        emit = self.emit
        if callable(emit):
            emit(mode_event(self.mode))
            self._announced = True

    def set_mode(self, mode: str) -> bool:
        """Switch announced pipeline.mode at runtime; resets utterance state and re-announces."""
        if not isinstance(mode, str) or mode not in PIPELINE_MODES:
            raise ValueError(f"pipeline.mode must be one of {PIPELINE_MODES}, got {mode!r}")
        if mode == self.mode:
            return False
        self._reset_gen += 1
        self.state.reset()
        self.mode = mode
        self._announced = False
        self.announce_mode()
        return True

    def reset(self, *, reannounce: bool = False) -> None:
        """Clear per-session BridgeState on WebSocket client disconnect.

        Preserves _announced by default so transport-level reconnect announcements do
        not duplicate server-side emit() callbacks; pass reannounce=True to emit
        pipeline.mode again on the next frame.
        """
        self._reset_gen += 1
        self.state.reset()
        if reannounce:
            self._announced = False

    async def handle_speak_event(self, event: Mapping[str, Any]) -> bool:
        """Speak State bus -> running pipeline. A live bargein broadcasts an
        InterruptionFrame up and down the pipeline (reaches TTS upstream of this tap),
        where cancel-by-turn drops the interrupted reply. Returns True if it interrupted."""
        gen = self._reset_gen
        frame = self.state.on_speak_event(event)
        if isinstance(frame, InterruptionFrame):
            await self.broadcast_interruption()
            return self._reset_gen == gen
        return False

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, (CancelFrame, EndFrame)):
            self._reset_gen += 1
            self.state.reset()
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, InterruptionFrame):
            meta = _frame_metadata(frame)
            source = meta.get("source")
            if source == "mode_switch":
                target_mode = meta.get("mode")
                if isinstance(target_mode, str) and target_mode in PIPELINE_MODES:
                    try:
                        changed = self.set_mode(target_mode)
                    except Exception:
                        self.emit_errors += 1
                        changed = True
                    if not changed:
                        self._reset_gen += 1
                        self.state.reset()
                else:
                    self._reset_gen += 1
                    self.state.reset()
                await self.push_frame(frame, direction)
                return
            if source == "disconnect":
                self._reset_gen += 1
                self.state.reset()
                await self.push_frame(frame, direction)
                return
        if not self._announced:
            try:
                self.announce_mode()
            except Exception:
                self.emit_errors += 1
        if direction == FrameDirection.DOWNSTREAM or isinstance(frame, InterruptionFrame):
            ev = self.state.frame_to_inbound(frame)
            if ev is not None:
                emit = self.emit
                if callable(emit):
                    try:
                        emit(dict(ev))
                    except Exception:
                        self.emit_errors += 1
        await self.push_frame(frame, direction)
