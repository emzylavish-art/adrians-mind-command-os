"""Voice Stream whisper_loop low-latency alternative skeleton.

Shape: audio frames → StubWhisperSTT → StubLLM → StubTTS → Speak State tap → out.
No intermediate write-to-disk speak step. Barge-in via InterruptionFrame.
Reuses SpeakStateBridge from server/speak_state (shared flat dir; no install).
Announces mode=whisper_loop. Dry-construct verifies wiring without API keys.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import Any, List

# Shared bridge lives in server/speak_state/; import without packaging/install.
_SPEAK_STATE_DIR = Path(__file__).resolve().parent.parent / "speak_state"
if str(_SPEAK_STATE_DIR) not in sys.path:
    sys.path.insert(0, str(_SPEAK_STATE_DIR))

from pipecat.frames.frames import (  # noqa: E402
    Frame,
    InterimTranscriptionFrame,
    InterruptionFrame,
    TextFrame,
    TranscriptionFrame,
)
from pipecat.pipeline.pipeline import Pipeline  # noqa: E402
from pipecat.pipeline.worker import PipelineParams, PipelineWorker  # noqa: E402
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor  # noqa: E402

from speak_state_bridge import PIPELINE_MODES, SpeakStateBridge  # noqa: E402

MODE = "whisper_loop"


class AudioFrameIn(FrameProcessor):
    """Placeholder mic/transport input — audio frames enter here."""

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        await self.push_frame(frame, direction)


class StubWhisperSTT(FrameProcessor):
    """Placeholder Whisper STT (swap for real Whisper / faster-whisper once keyed)."""

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        await self.push_frame(frame, direction)


EARLY_START_WORDS = 3  # start replying on a stable-enough partial, before stt.final


class StubLLM(FrameProcessor):
    """Placeholder LLM — low-latency stub; swap for real model later.

    Transcription frames always pass through (Speak State needs stt.partial/stt.final).
    Early start: the reply begins once per turn on the first partial with
    >= EARLY_START_WORDS words, or on the final if no partial qualified.
    """

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self.replied_this_turn = False

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, InterimTranscriptionFrame):
            await self.push_frame(frame, direction)
            if not self.replied_this_turn and len(frame.text.split()) >= EARLY_START_WORDS:
                self.replied_this_turn = True
                await self.push_frame(TextFrame(text=f"[whisper-llm] {frame.text}"), direction)
            return
        if isinstance(frame, TranscriptionFrame):
            await self.push_frame(frame, direction)
            if not self.replied_this_turn:
                await self.push_frame(TextFrame(text=f"[whisper-llm] {frame.text}"), direction)
            self.replied_this_turn = False  # turn ends at final
            return
        if isinstance(frame, InterruptionFrame):
            self.replied_this_turn = False
        if isinstance(frame, TextFrame):
            await self.push_frame(TextFrame(text=f"[whisper-llm] {frame.text}"), direction)
            return
        await self.push_frame(frame, direction)


class StubTTS(FrameProcessor):
    """Placeholder TTS — cancels on InterruptionFrame (barge-in path)."""

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self.speaking = False

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, InterruptionFrame):
            self.speaking = False
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, TextFrame) and not isinstance(
            frame, (InterimTranscriptionFrame, TranscriptionFrame)
        ):
            self.speaking = True
        await self.push_frame(frame, direction)


class AudioFrameOut(FrameProcessor):
    """Placeholder transport output — speech frames leave here (no disk write)."""

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        await self.push_frame(frame, direction)


def build_processors(emit=None, mode: str = MODE) -> List[FrameProcessor]:
    """Ordered chain: audio in → Whisper STT → LLM → TTS → Speak State → out."""
    if mode != MODE:
        raise ValueError(f"whisper_loop build_processors expects mode={MODE!r}, got {mode!r}")
    emit = emit or (lambda ev: None)
    return [
        AudioFrameIn(),
        StubWhisperSTT(),
        StubLLM(),
        StubTTS(),
        SpeakStateBridge(emit=emit, mode=mode),
        AudioFrameOut(),
    ]


def build_pipeline(emit=None) -> Pipeline:
    return Pipeline(build_processors(emit=emit))


def build_worker(pipeline: Pipeline | None = None) -> PipelineWorker:
    pipeline = pipeline or build_pipeline()
    params = PipelineParams(
        enable_metrics=True,
        enable_usage_metrics=False,
    )
    return PipelineWorker(pipeline, params=params, enable_rtvi=False)


def dry_construct() -> dict[str, Any]:
    """Import + construct check. No network, no secrets, no live audio."""
    emitted: list[dict[str, Any]] = []
    processors = build_processors(emit=emitted.append)
    pipeline = Pipeline(processors)
    worker = build_worker(pipeline)
    # Announce mode the same way a live run would (SpeakStateBridge.announce_mode).
    bridge = next(p for p in processors if isinstance(p, SpeakStateBridge))
    bridge.announce_mode()
    return {
        "ok": True,
        "mode": MODE,
        "pipeline": type(pipeline).__name__,
        "processor_count": len(processors),
        "processor_types": [type(p).__name__ for p in processors],
        "interruption_frame": InterruptionFrame.__name__,
        "barge_in": "bargein → InterruptionFrame via SpeakStateBridge; StubTTS.speaking=False",
        "worker_type": type(worker).__name__,
        "speak_state_bridge": True,
        "bridge_mode_announce": emitted[0] if emitted else None,
        "pipeline_modes": list(PIPELINE_MODES),
        "no_disk_speak_step": True,
        "pipecat_ai": "1.15.0",
        "note": "skeleton only; live Whisper STT/TTS needs XAI_VOICE_API_KEY (or Whisper stack)",
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Voice Stream whisper_loop skeleton")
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
        "Live run not wired yet. Use: python -m loop --dry-construct",
        file=sys.stderr,
    )
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
