"""Live duplex WebSocket audio server for Voice Stream Pipecat primary path.

Wires pipecat's SingleClientWebsocketServerTransport with a raw-PCM + JSON Speak State
serializer:
- Inbound binary frames: raw PCM16 mono bytes -> InputAudioRawFrame (no disk writes).
  Supports narrowband/phone-width wire sample rates (e.g. 8 kHz) by resampling to the
  internal pipeline sample rate (16 kHz) in memory.
- Inbound JSON text frames:
    {"type": "bargein"} | {"type": "interrupt"} -> InterruptionFrame (instant barge-in)
    {"type": "text", "text": "..."} -> TranscriptionFrame
- Outbound binary frames: OutputAudioRawFrame / TTSAudioRawFrame -> raw PCM16 bytes
  (optionally resampled to the wire output_sample_rate, e.g. 8 kHz).
- Outbound JSON text frames: InterruptionFrame -> {"type": "interrupted"};
    OutputTransportMessage(Urgent)Frame -> JSON Speak State / control payloads.

Supports both stub mode (zero models, fast unit/loopback checks) and real local CPU models
(--real-local, reusing server/whisper_loop/loop.py's Silero VAD, faster-whisper, llama.cpp,
Piper TTS, and optional EchoCancelIn) while announcing pipeline.mode = "pipecat" (or
"whisper_loop" when requested).
"""

from __future__ import annotations

import argparse
import asyncio
import datetime
import json
import sys
from pathlib import Path
from typing import Any, Callable, List

import numpy as np
from pipecat.frames.frames import (
    Frame,
    InputAudioRawFrame,
    InterruptionFrame,
    OutputAudioRawFrame,
    OutputTransportMessageFrame,
    OutputTransportMessageUrgentFrame,
    TranscriptionFrame,
)
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.runner import WorkerRunner
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.serializers.base_serializer import FrameSerializer
from pipecat.transports.websocket.server import (
    SingleClientWebsocketServerParams,
    SingleClientWebsocketServerTransport,
)

_HERE = Path(__file__).resolve().parent
_SPEAK_STATE_DIR = _HERE.parent / "speak_state"
_WHISPER_LOOP_DIR = _HERE.parent / "whisper_loop"
for _d in (_HERE, _SPEAK_STATE_DIR):
    if str(_d) not in sys.path:
        sys.path.insert(0, str(_d))

try:
    import soxr as _soxr  # type: ignore[import-untyped]
except Exception:  # pragma: no cover - fallback when soxr unavailable
    _soxr = None

RESAMPLER_BACKEND = "soxr" if _soxr is not None else "linear"

from pipeline import StubLLM, StubSTT, StubTTS  # noqa: E402
from speak_state_bridge import PIPELINE_MODES, SpeakStateBridge  # noqa: E402


def resample_pcm16_mono(raw: bytes, src_sr: int, dst_sr: int) -> bytes:
    """In-memory anti-aliased polyphase PCM16 mono resampler (zero disk writes).

    Uses libsoxr HQ one-shot polyphase resampling (~46 dB out-of-band rejection,
    0 ms stream buffering delay, ~0.036 ms per 20 ms chunk) with linear fallback.
    """
    if not raw or src_sr == dst_sr or src_sr <= 0 or dst_sr <= 0:
        return raw
    n_in = len(raw) // 2
    if n_in == 0:
        return b""
    samples_i16 = np.frombuffer(raw[: n_in * 2], dtype=np.int16)
    if _soxr is not None and n_in >= 4:
        out_i16 = _soxr.resample(samples_i16, src_sr, dst_sr, quality="HQ")
        return np.asarray(out_i16, dtype=np.int16).tobytes()
    samples = samples_i16.astype(np.float32)
    n_out = max(1, int(round(n_in * dst_sr / src_sr)))
    if n_in == 1:
        out = np.full(n_out, samples[0], dtype=np.float32)
    else:
        x_old = np.arange(n_in, dtype=np.float64)
        x_new = np.linspace(0.0, n_in - 1, n_out, dtype=np.float64)
        out = np.interp(x_new, x_old, samples)
    return np.clip(np.rint(out), -32768, 32767).astype(np.int16).tobytes()


class RawPcmSpeakSerializer(FrameSerializer):
    """Zero-copy raw PCM16 binary + JSON control FrameSerializer for duplex WebSocket audio."""

    def __init__(
        self,
        input_sample_rate: int = 16000,
        input_channels: int = 1,
        pipeline_sample_rate: int | None = None,
        output_sample_rate: int | None = None,
        **kwargs,
    ):
        super().__init__(**kwargs)
        self.input_sample_rate = input_sample_rate
        self.input_channels = input_channels
        self.pipeline_sample_rate = pipeline_sample_rate or input_sample_rate
        self.output_sample_rate = output_sample_rate
        self._pending_bargein_ids: list[str] = []

    async def serialize(self, frame: Frame) -> str | bytes | None:
        if self.should_ignore_frame(frame):
            return None
        if isinstance(frame, OutputAudioRawFrame):
            if not frame.audio:
                return None
            raw = bytes(frame.audio)
            if (
                self.output_sample_rate
                and frame.sample_rate
                and frame.sample_rate != self.output_sample_rate
                and frame.num_channels == 1
            ):
                raw = resample_pcm16_mono(raw, frame.sample_rate, self.output_sample_rate)
            return raw
        if isinstance(frame, InterruptionFrame):
            payload: dict[str, Any] = {"type": "interrupted"}
            if self._pending_bargein_ids:
                payload["id"] = self._pending_bargein_ids.pop(0)
            return json.dumps(payload)
        if isinstance(frame, (OutputTransportMessageFrame, OutputTransportMessageUrgentFrame)):
            return json.dumps(frame.message)
        return None

    async def deserialize(self, data: str | bytes) -> Frame | None:
        if isinstance(data, (bytes, bytearray, memoryview)):
            raw = bytes(data)
            if not raw:
                return None
            out_sr = self.pipeline_sample_rate
            if self.input_sample_rate != out_sr and self.input_channels == 1:
                raw = resample_pcm16_mono(raw, self.input_sample_rate, out_sr)
            return InputAudioRawFrame(
                audio=raw,
                sample_rate=out_sr,
                num_channels=self.input_channels,
            )
        if isinstance(data, str):
            try:
                msg = json.loads(data)
            except json.JSONDecodeError:
                return None
            if not isinstance(msg, dict):
                return None
            mtype = msg.get("type")
            if mtype in ("bargein", "interrupt"):
                bid = msg.get("id")
                if bid is not None and str(bid):
                    self._pending_bargein_ids.append(str(bid))
                return InterruptionFrame()
            if mtype in ("text", "transcription"):
                text = str(msg.get("text", "")).strip()
                if not text:
                    return None
                ts = str(
                    msg.get("timestamp")
                    or datetime.datetime.now(datetime.timezone.utc).isoformat()
                )
                return TranscriptionFrame(
                    text=text,
                    user_id=str(msg.get("user_id") or "ws-user"),
                    timestamp=ts,
                )
        return None


class SpeakStateForwarder(FrameProcessor):
    """Forwards SpeakStateBridge events to the WebSocket client as urgent transport messages."""

    def __init__(self, emit: Callable[[dict[str, Any]], None] | None = None, **kwargs):
        super().__init__(**kwargs)
        self._emit = emit
        self._pending: list[dict[str, Any]] = []

    def record(self, event: dict[str, Any]) -> None:
        if self._emit is not None:
            self._emit(event)
        self._pending.append(event)

    async def _flush(self) -> None:
        while self._pending:
            ev = self._pending.pop(0)
            await self.push_frame(
                OutputTransportMessageUrgentFrame(message=ev),
                FrameDirection.DOWNSTREAM,
            )

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        await self._flush()
        await self.push_frame(frame, direction)
        await self._flush()


def build_ws_transport(
    host: str = "127.0.0.1",
    port: int = 8765,
    audio_in_sample_rate: int = 16000,
    audio_out_sample_rate: int = 16000,
    pipeline_sample_rate: int = 16000,
    add_wav_header: bool = False,
) -> SingleClientWebsocketServerTransport:
    serializer = RawPcmSpeakSerializer(
        input_sample_rate=audio_in_sample_rate,
        pipeline_sample_rate=pipeline_sample_rate,
        output_sample_rate=audio_out_sample_rate,
    )
    params = SingleClientWebsocketServerParams(
        audio_in_enabled=True,
        audio_out_enabled=True,
        audio_in_sample_rate=pipeline_sample_rate,
        audio_out_sample_rate=pipeline_sample_rate,
        add_wav_header=add_wav_header,
        serializer=serializer,
    )
    return SingleClientWebsocketServerTransport(params=params, host=host, port=port)


def build_ws_processors(
    transport: SingleClientWebsocketServerTransport,
    emit: Callable[[dict[str, Any]], None] | None = None,
    mode: str = "pipecat",
    use_real_local: bool = False,
    forward_speak_events: bool = True,
) -> List[FrameProcessor]:
    """Build ordered duplex WebSocket speak-path processors.

    When use_real_local=True, reuses server/whisper_loop/loop.py's real local processor
    factories (Silero VAD, faster-whisper, llama.cpp, Piper TTS, optional EchoCancelIn)
    bracketed by transport.input() and transport.output().
    """
    if mode not in PIPELINE_MODES:
        raise ValueError(f"unknown pipeline.mode {mode!r}")

    fwd = SpeakStateForwarder(emit=emit) if forward_speak_events else None
    bridge_emit = fwd.record if fwd is not None else (emit or (lambda ev: None))

    if use_real_local:
        if str(_WHISPER_LOOP_DIR) not in sys.path:
            sys.path.insert(0, str(_WHISPER_LOOP_DIR))
        import loop as wl  # noqa: E402

        wl_procs = wl.build_processors(emit=lambda _ev: None, mode="whisper_loop")
        # Drop placeholder AudioFrameIn (index 0) and swap whisper_loop's SpeakStateBridge
        # for one announcing our requested pipeline.mode (e.g. "pipecat"), while keeping
        # AudioFrameOut (if EchoCancelIn attached a playback_tap) before transport.output().
        middle = [
            SpeakStateBridge(emit=bridge_emit, mode=mode)
            if type(p).__name__ == "SpeakStateBridge"
            else p
            for p in wl_procs[1:]
        ]
        return [
            transport.input(),
            *middle,
            *([fwd] if fwd is not None else []),
            transport.output(),
        ]

    return [
        transport.input(),
        StubSTT(),
        StubLLM(),
        StubTTS(),
        SpeakStateBridge(emit=bridge_emit, mode=mode),
        *([fwd] if fwd is not None else []),
        transport.output(),
    ]


def build_ws_worker(
    host: str = "127.0.0.1",
    port: int = 8765,
    mode: str = "pipecat",
    audio_in_sample_rate: int = 16000,
    audio_out_sample_rate: int = 16000,
    pipeline_sample_rate: int = 16000,
    use_real_local: bool = False,
    emit: Callable[[dict[str, Any]], None] | None = None,
    forward_speak_events: bool = True,
) -> tuple[SingleClientWebsocketServerTransport, Pipeline, PipelineWorker]:
    transport = build_ws_transport(
        host=host,
        port=port,
        audio_in_sample_rate=audio_in_sample_rate,
        audio_out_sample_rate=audio_out_sample_rate,
        pipeline_sample_rate=pipeline_sample_rate,
    )
    procs = build_ws_processors(
        transport=transport,
        emit=emit,
        mode=mode,
        use_real_local=use_real_local,
        forward_speak_events=forward_speak_events,
    )
    pipeline = Pipeline(procs)
    worker = PipelineWorker(
        pipeline,
        params=PipelineParams(
            audio_in_sample_rate=pipeline_sample_rate,
            audio_out_sample_rate=pipeline_sample_rate,
            enable_metrics=True,
            enable_usage_metrics=False,
        ),
        enable_rtvi=False,
    )
    return transport, pipeline, worker


def dry_construct(
    mode: str = "pipecat",
    use_real_local: bool = False,
    wire_sample_rate: int = 16000,
) -> dict[str, Any]:
    """Construct transport + serializer + pipeline + worker with no network socket opened."""
    transport, pipeline, worker = build_ws_worker(
        host="127.0.0.1",
        port=0,
        mode=mode,
        audio_in_sample_rate=wire_sample_rate,
        audio_out_sample_rate=wire_sample_rate,
        use_real_local=use_real_local,
    )
    procs = build_ws_processors(
        transport=transport,
        mode=mode,
        use_real_local=use_real_local,
    )
    return {
        "ok": True,
        "mode": mode,
        "transport": type(transport).__name__,
        "serializer": RawPcmSpeakSerializer.__name__,
        "pipeline": type(pipeline).__name__,
        "worker": type(worker).__name__,
        "wire_sample_rate": wire_sample_rate,
        "pipeline_sample_rate": 16000,
        "processor_count": len(procs),
        "processor_types": [type(p).__name__ for p in procs],
        "use_real_local": use_real_local,
    }


async def run_ws_server(
    host: str = "127.0.0.1",
    port: int = 8765,
    mode: str = "pipecat",
    wire_sample_rate: int = 16000,
    use_real_local: bool = False,
    handle_sigint: bool = True,
) -> None:
    _transport, _pipeline, worker = build_ws_worker(
        host=host,
        port=port,
        mode=mode,
        audio_in_sample_rate=wire_sample_rate,
        audio_out_sample_rate=wire_sample_rate,
        use_real_local=use_real_local,
    )
    runner = WorkerRunner(handle_sigint=handle_sigint)
    await runner.add_workers(worker)
    await runner.run()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Voice Stream Pipecat WebSocket audio server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--mode", choices=sorted(PIPELINE_MODES), default="pipecat")
    parser.add_argument("--wire-sample-rate", type=int, default=16000, help="Wire PCM16 rate (e.g. 8000 or 16000)")
    parser.add_argument("--real-local", action="store_true", help="Wire local VAD/STT/LLM/TTS")
    parser.add_argument("--dry-construct", action="store_true", help="Build only; no socket")
    args = parser.parse_args(argv)
    if args.dry_construct:
        print(
            json.dumps(
                dry_construct(
                    mode=args.mode,
                    use_real_local=args.real_local,
                    wire_sample_rate=args.wire_sample_rate,
                ),
                indent=2,
            )
        )
        return 0
    asyncio.run(
        run_ws_server(
            host=args.host,
            port=args.port,
            mode=args.mode,
            wire_sample_rate=args.wire_sample_rate,
            use_real_local=args.real_local,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
