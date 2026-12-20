"""Voice Stream Pipecat skeleton (pipecat-ai==1.15.0).

Wires transport → STT → LLM → TTS. Barge-in via InterruptionFrame
(PipelineParams.allow_interruptions was removed in 1.x; use InterruptionFrame).
Dry-construct mode verifies imports and Pipeline/Worker construction without API keys.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import Any, List

from pipecat.frames.frames import (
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
        if cut_below_id > self.cut_below_id:
            self.cut_below_id = cut_below_id

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, InterruptionFrame):
            self.cut_below_id = max(self.cut_below_id, frame.id)
            await self.push_frame(frame, direction)
            return
        if (
            isinstance(frame, (VADUserStartedSpeakingFrame, UserStartedSpeakingFrame))
            and direction == FrameDirection.DOWNSTREAM
        ):
            self.cut_below_id = max(self.cut_below_id, frame.id)
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, InterimTranscriptionFrame):
            await self.push_frame(frame, direction)  # pass through for stt.partial
            return
        if isinstance(frame, TranscriptionFrame):
            await self.push_frame(frame, direction)  # pass through for stt.final
            if frame.id < self.cut_below_id:
                self.dropped_turns += 1
                return
            reply = TextFrame(text=f"[stub-llm] {frame.text}")
            reply.metadata[TURN_SRC_KEY] = frame.id  # turn = id of the transcript it answers
            await self.push_frame(reply, direction)
            return
        if isinstance(frame, TextFrame):
            await self.push_frame(TextFrame(text=f"[stub-llm] {frame.text}"), direction)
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
        if cut_below_id > self.cut_below_id:
            self.cut_below_id = cut_below_id

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, InterruptionFrame):
            self.speaking = False
            # Cancel by turn, not arrival order: InterruptionFrame is a SystemFrame and can
            # overtake a queued reply. Any reply answering a transcript created before this
            # interruption (pipecat frame ids are globally increasing) is dropped.
            self.cut_below_id = max(self.cut_below_id, frame.id)
            await self.push_frame(frame, direction)
            return
        if (
            isinstance(frame, (VADUserStartedSpeakingFrame, UserStartedSpeakingFrame))
            and direction == FrameDirection.DOWNSTREAM
        ):
            if self.speaking:
                self.speaking = False
                self.vad_dropped += 1
            self.cut_below_id = max(self.cut_below_id, frame.id)
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, TextFrame) and not isinstance(
            frame, (InterimTranscriptionFrame, TranscriptionFrame)
        ):
            src = frame.metadata.get(TURN_SRC_KEY)
            if src is not None and src < self.cut_below_id:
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
    emit = emit or (lambda ev: None)
    return [
        StubTransportInput(),
        StubSTT(),
        StubLLM(),
        StubTTS(),
        SpeakStateBridge(emit=emit, mode=mode),
        StubTransportOutput(),
    ]


def build_pipeline() -> Pipeline:
    """Construct the speak-path Pipeline."""
    return Pipeline(build_processors())


def build_worker(pipeline: Pipeline | None = None) -> PipelineWorker:
    pipeline = pipeline or build_pipeline()
    params = PipelineParams(
        enable_metrics=True,
        enable_usage_metrics=False,
    )
    # Interruptions: push InterruptionFrame upstream (Speak State barge-in → here).
    return PipelineWorker(pipeline, params=params, enable_rtvi=False)


def dry_construct() -> dict[str, Any]:
    """Import + construct check. No network, no secrets."""
    pipeline = build_pipeline()
    worker = build_worker(pipeline)
    processors = build_processors()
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
        "pipeline_modes": list(PIPELINE_MODES),
        "pipecat_ai": "1.15.0",
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Voice Stream Pipecat skeleton")
    parser.add_argument(
        "--dry-construct",
        action="store_true",
        help="Build pipeline/worker and print JSON; no live audio",
    )
    args = parser.parse_args(argv)
    if args.dry_construct:
        import json

        result = dry_construct()
        print(json.dumps(result, indent=2))
        return 0 if result.get("ok") else 1
    print(
        "Live run not wired yet. Use: python -m pipeline --dry-construct",
        file=sys.stderr,
    )
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
