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

import time
from typing import Any, Callable, Optional

from pipecat.frames.frames import (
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
INBOUND_TYPES = (
    "tts.start",
    "tts.chunk_played",
    "tts.end",
    "stt.partial",
    "stt.final",
    "pipeline.mode",
)


def mode_event(mode: str) -> dict[str, Any]:
    if mode not in PIPELINE_MODES:
        raise ValueError(f"pipeline.mode must be one of {PIPELINE_MODES}, got {mode!r}")
    return {"type": "pipeline.mode", "mode": mode}


class BridgeState:
    """Tracks utterance id and STT timing so events carry contract fields."""

    def __init__(self, clock: Callable[[], float] = time.monotonic):
        self.clock = clock
        self.utterance_seq = 0
        self.utterance_id: Optional[str] = None
        self.speech_end_t: Optional[float] = None  # set on vad.speech_end
        self.stale_bargeins = 0

    def mark_speech_end(self) -> None:
        self.speech_end_t = self.clock()

    def reset(self) -> None:
        """Clear per-session utterance and STT timing state on client disconnect."""
        self.utterance_id = None
        self.speech_end_t = None

    def _stt_latency_ms(self) -> int:
        if self.speech_end_t is None:
            return 0
        return max(0, int((self.clock() - self.speech_end_t) * 1000))

    def frame_to_inbound(self, frame: Frame) -> Optional[dict[str, Any]]:
        if isinstance(frame, InterruptionFrame):
            if (getattr(frame, "metadata", None) or {}).get("source") == "disconnect":
                self.reset()
            else:
                self.utterance_id = None
            return None
        if isinstance(frame, TTSStartedFrame):
            self.utterance_seq += 1
            self.utterance_id = frame.context_id or f"utt-{self.utterance_seq}"
            return {"type": "tts.start", "utterance_id": self.utterance_id}
        if isinstance(frame, TTSAudioRawFrame) and self.utterance_id:
            return {"type": "tts.chunk_played", "utterance_id": self.utterance_id}
        if isinstance(frame, TTSStoppedFrame) and self.utterance_id:
            ev = {"type": "tts.end", "utterance_id": self.utterance_id}
            self.utterance_id = None
            return ev
        if isinstance(frame, InterimTranscriptionFrame):
            return {"type": "stt.partial", "text": frame.text, "latency_ms": self._stt_latency_ms()}
        if isinstance(frame, TranscriptionFrame):
            return {"type": "stt.final", "text": frame.text, "latency_ms": self._stt_latency_ms()}
        return None

    def on_speak_event(self, event: dict[str, Any]) -> Optional[Frame]:
        """Speak State -> pipeline. bargein cancels TTS; speech_end starts the STT clock."""
        t = event.get("type")
        if t == "vad.speech_end":
            self.mark_speech_end()
            return None
        if t == "bargein":
            target = event.get("tts_utterance_id")
            if target is not None and target != self.utterance_id:
                # Stale barge-in for an utterance that already ended or was replaced:
                # ignore it so it cannot cut a newer reply.
                self.stale_bargeins += 1
                return None
            self.utterance_id = None
            return InterruptionFrame()
        return None


class SpeakStateBridge(FrameProcessor):
    """Pass-through tap that emits PipelineInbound events to a sink callback."""

    def __init__(self, emit: Callable[[dict[str, Any]], None], mode: str = "pipecat", **kwargs):
        super().__init__(**kwargs)
        self.emit = emit
        self.state = BridgeState()
        self.mode = mode
        self._announced = False

    def announce_mode(self) -> None:
        self.emit(mode_event(self.mode))
        self._announced = True

    def set_mode(self, mode: str) -> bool:
        """Switch announced pipeline.mode at runtime; resets utterance state and re-announces."""
        if mode not in PIPELINE_MODES:
            raise ValueError(f"pipeline.mode must be one of {PIPELINE_MODES}, got {mode!r}")
        if mode == self.mode:
            return False
        self.state.reset()
        self.mode = mode
        self.announce_mode()
        return True

    def reset(self) -> None:
        """Clear per-session BridgeState on WebSocket client disconnect."""
        self.state.reset()

    async def handle_speak_event(self, event: dict[str, Any]) -> bool:
        """Speak State bus -> running pipeline. A live bargein broadcasts an
        InterruptionFrame up and down the pipeline (reaches TTS upstream of this tap),
        where cancel-by-turn drops the interrupted reply. Returns True if it interrupted."""
        frame = self.state.on_speak_event(event)
        if isinstance(frame, InterruptionFrame):
            await self.broadcast_interruption()
            return True
        return False

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if not self._announced:
            self.announce_mode()
        if (
            isinstance(frame, InterruptionFrame)
            and (getattr(frame, "metadata", None) or {}).get("source") == "mode_switch"
        ):
            target_mode = (getattr(frame, "metadata", None) or {}).get("mode")
            if isinstance(target_mode, str) and target_mode in PIPELINE_MODES:
                self.set_mode(target_mode)
            else:
                self.state.reset()
            await self.push_frame(frame, direction)
            return
        ev = self.state.frame_to_inbound(frame)
        if ev is not None:
            self.emit(ev)
        await self.push_frame(frame, direction)
