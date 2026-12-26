"""Voice Stream Pipecat skeleton (pipecat-ai==1.15.0).

Wires transport → STT → LLM → TTS. Barge-in via InterruptionFrame
(PipelineParams.allow_interruptions was removed in 1.x; use InterruptionFrame).
Dry-construct mode verifies imports and Pipeline/Worker construction without API keys.
"""

from __future__ import annotations

import argparse
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any, List

from pipecat.frames.frames import (
    CancelFrame,
    EndFrame,
    Frame,
    InterimTranscriptionFrame,
    InterruptionFrame,
    TextFrame,
    TranscriptionFrame,
    UserStartedSpeakingFrame,
    VADUserStartedSpeakingFrame,
)
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor

# Shared bridge lives in server/speak_state/ (flat dir, no install).
_SPEAK_STATE_DIR = Path(__file__).resolve().parent.parent / "speak_state"
if str(_SPEAK_STATE_DIR) not in sys.path:
    sys.path.insert(0, str(_SPEAK_STATE_DIR))

from speak_state_bridge import PIPELINE_MODES, SpeakStateBridge  # noqa: E402


TURN_SRC_KEY = "vs_turn_src_id"
_MAX_TEXT_CHARS = 32_768


def _valid_frame_id(val: Any) -> int | None:
    if isinstance(val, int) and not isinstance(val, bool) and 0 <= val <= sys.maxsize:
        return val
    return None


def _is_stale_turn(frame: Frame, fid: int | None, cut_below_id: int) -> tuple[bool, int | None]:
    meta = getattr(frame, "metadata", None)
    src = _valid_frame_id(meta.get(TURN_SRC_KEY)) if isinstance(meta, Mapping) else None
    stale = (
        (src is not None and src < cut_below_id)
        or (src is None and fid is not None and fid < cut_below_id)
        or (src is None and fid is None and cut_below_id > 0)
    )
    return stale, src


class StubTransportInput(FrameProcessor):
    """Placeholder for transport.input() until a real transport is wired."""

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        await self.push_frame(frame, direction)


class StubSTT(FrameProcessor):
    """Placeholder STT (Deepgram / Whisper / xAI) — swap for a real service."""

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        await self.push_frame(frame, direction)


class StubLLM(FrameProcessor):
    """Placeholder LLM — swap for OpenAI / xAI / etc."""

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self.cut_below_id = 0
        self.dropped_turns = 0

    def reset(self, cut_below_id: int = 0) -> None:
        """Synchronously advance turn watermark on client disconnect/reset."""
        cid = _valid_frame_id(cut_below_id)
        if cid is not None and cid > self.cut_below_id:
            self.cut_below_id = cid

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        fid = _valid_frame_id(getattr(frame, "id", None))
        if isinstance(frame, (InterruptionFrame, CancelFrame, EndFrame)):
            self.reset(fid or 0)
            await self.push_frame(frame, direction)
            return
        if (
            isinstance(frame, (VADUserStartedSpeakingFrame, UserStartedSpeakingFrame))
            and direction == FrameDirection.DOWNSTREAM
        ):
            if fid is not None and fid > self.cut_below_id:
                self.cut_below_id = fid
            await self.push_frame(frame, direction)
            return
        if direction != FrameDirection.DOWNSTREAM:
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, InterimTranscriptionFrame):
            await self.push_frame(frame, direction)  # pass through for stt.partial
            return
        if isinstance(frame, TranscriptionFrame):
            await self.push_frame(frame, direction)  # pass through for stt.final
            if (fid is not None and fid < self.cut_below_id) or (
                fid is None and self.cut_below_id > 0
            ):
                self.dropped_turns += 1
                return
            text = frame.text[:_MAX_TEXT_CHARS] if isinstance(frame.text, str) else ""
            reply = TextFrame(text=f"[stub-llm] {text}")
            if fid is not None:
                reply.metadata[TURN_SRC_KEY] = fid  # turn = id of the transcript it answers
            await self.push_frame(reply, direction)
            return
        if isinstance(frame, TextFrame):
            stale, src = _is_stale_turn(frame, fid, self.cut_below_id)
            if stale:
                self.dropped_turns += 1
                return
            text = frame.text[:_MAX_TEXT_CHARS] if isinstance(frame.text, str) else ""
            reply = TextFrame(text=f"[stub-llm] {text}")
            turn_src = src if src is not None else fid
            if turn_src is not None:
                reply.metadata[TURN_SRC_KEY] = turn_src
            await self.push_frame(reply, direction)
            return
        await self.push_frame(frame, direction)


class StubTTS(FrameProcessor):
    """Placeholder TTS — cancels on InterruptionFrame and VAD user speech start."""

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self.speaking = False
        self.cut_below_id = 0
        self.dropped_replies = 0
        self.vad_dropped = 0

    def reset(self, cut_below_id: int = 0) -> None:
        """Synchronously clear speaking state and drop pre-disconnect turns."""
        self.speaking = False
        cid = _valid_frame_id(cut_below_id)
        if cid is not None and cid > self.cut_below_id:
            self.cut_below_id = cid

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        fid = _valid_frame_id(getattr(frame, "id", None))
        if isinstance(frame, (InterruptionFrame, CancelFrame)):
            # Cancel by turn, not arrival order: InterruptionFrame/CancelFrame can
            # overtake a queued reply. Any reply answering a transcript created before this
            # interruption (pipecat frame ids are globally increasing) is dropped.
            self.reset(fid or 0)
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, EndFrame):
            if fid is not None and fid > self.cut_below_id:
                self.cut_below_id = fid
            await self.push_frame(frame, direction)
            return
        if (
            isinstance(frame, (VADUserStartedSpeakingFrame, UserStartedSpeakingFrame))
            and direction == FrameDirection.DOWNSTREAM
        ):
            if self.speaking:
                self.speaking = False
                self.vad_dropped += 1
            if fid is not None and fid > self.cut_below_id:
                self.cut_below_id = fid
            await self.push_frame(frame, direction)
            return
        if (
            direction == FrameDirection.DOWNSTREAM
            and isinstance(frame, TextFrame)
            and not isinstance(frame, (InterimTranscriptionFrame, TranscriptionFrame))
        ):
            stale, _ = _is_stale_turn(frame, fid, self.cut_below_id)
            if stale:
                self.dropped_replies += 1
                return  # stale reply from an interrupted turn
            self.speaking = True
        await self.push_frame(frame, direction)


class StubTransportOutput(FrameProcessor):
    """Placeholder for transport.output()."""

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        await self.push_frame(frame, direction)


def build_processors(emit=None, mode: str = "pipecat") -> List[FrameProcessor]:
    """Ordered chain: transport in → STT → LLM → TTS → Speak State tap → transport out."""
    if not isinstance(mode, str) or mode not in PIPELINE_MODES:
        raise ValueError(f"unknown pipeline.mode {mode!r}")
    if emit is not None and not callable(emit):
        raise TypeError("emit must be callable or None")
    emit = emit or (lambda ev: None)
    return [
        StubTransportInput(),
        StubSTT(),
        StubLLM(),
        StubTTS(),
        SpeakStateBridge(emit=emit, mode=mode),
        StubTransportOutput(),
    ]


def build_pipeline(emit=None, mode: str = "pipecat") -> Pipeline:
    """Construct the speak-path Pipeline."""
    return Pipeline(build_processors(emit=emit, mode=mode))


def build_worker(pipeline: Pipeline | None = None) -> PipelineWorker:
    if pipeline is not None and not isinstance(pipeline, Pipeline):
        raise TypeError(f"pipeline must be a Pipeline or None, got {type(pipeline).__name__}")
    pipeline = pipeline or build_pipeline()
    params = PipelineParams(
        enable_metrics=True,
        enable_usage_metrics=False,
    )
    # Interruptions: push InterruptionFrame upstream (Speak State barge-in → here).
    return PipelineWorker(pipeline, params=params, enable_rtvi=False)


def dry_construct() -> dict[str, Any]:
    """Import + construct check. No network, no secrets."""
    emitted: list[dict[str, Any]] = []
    processors = build_processors(emit=emitted.append)
    pipeline = Pipeline(processors)
    worker = build_worker(pipeline)
    bridge = next(p for p in processors if isinstance(p, SpeakStateBridge))
    bridge.announce_mode()
    return {
        "ok": True,
        "pipecat_pipeline": type(pipeline).__name__,
        "processor_count": len(processors),
        "processor_types": [type(p).__name__ for p in processors],
        "interruption_frame": InterruptionFrame.__name__,
        "barge_in": "InterruptionFrame → StubTTS.speaking=False",
        "worker_type": type(worker).__name__,
        "mode": "pipecat",
        "speak_state_bridge": "SpeakStateBridge (PipelineInbound per events.ts @ 2f2339e)",
        "bridge_mode_announce": emitted[0] if emitted else None,
        "pipeline_modes": list(PIPELINE_MODES),
        "pipecat_ai": "1.15.0",
    }


def main(argv: Sequence[str] | None = None) -> int:
    if isinstance(argv, (str, bytes, bytearray, memoryview)):
        print("usage: pipeline.py [--dry-construct] (argv must be a sequence of args, not str/bytes)", file=sys.stderr)
        return 2
    parser = argparse.ArgumentParser(description="Voice Stream Pipecat skeleton")
    parser.add_argument(
        "--dry-construct",
        action="store_true",
        help="Build pipeline/worker and print JSON; no live audio",
    )
    args = parser.parse_args(list(argv) if argv is not None else None)
    if args.dry_construct:
        import json

        result = dry_construct()
        print(json.dumps(result, indent=2, allow_nan=False))
        return 0 if isinstance(result, Mapping) and result.get("ok") is True else 1
    print(
        "Live run not wired yet. Use: python -m pipeline --dry-construct",
        file=sys.stderr,
    )
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
