"""Real local STT for whisper_loop: faster-whisper over buffered InputAudioRawFrame audio.

Optional: used only when faster-whisper imports (see loop.make_stt). Audio stays in memory
(no disk write). On VADUserStoppedSpeakingFrame / UserStoppedSpeakingFrame the buffered
turn is resampled to 16 kHz and transcribed in a worker thread, then a TranscriptionFrame
is pushed. last_latency_ms = end-of-speech frame seen -> TranscriptionFrame pushed.
"""

from __future__ import annotations

import asyncio
import os
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from faster_whisper import WhisperModel
from pipecat.frames.frames import (
    Frame,
    InputAudioRawFrame,
    TranscriptionFrame,
    UserStoppedSpeakingFrame,
    VADUserStoppedSpeakingFrame,
)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor

_MODELS = Path(__file__).resolve().parents[2] / ".models"
_CACHE: dict[str, WhisperModel] = {}


def load_model(name: str = "tiny.en") -> WhisperModel:
    if name not in _CACHE:
        _CACHE[name] = WhisperModel(name, device="cpu", compute_type="int8",
                                    cpu_threads=min(4, os.cpu_count() or 1),
                                    download_root=str(_MODELS))
    return _CACHE[name]


def to_16k(pcm16: bytes, rate: int) -> np.ndarray:
    x = np.frombuffer(pcm16, dtype=np.int16).astype(np.float32) / 32768.0
    if rate == 16000 or len(x) == 0:
        return x
    n = int(len(x) * 16000 / rate)
    return np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x).astype(np.float32)


class FasterWhisperSTT(FrameProcessor):
    def __init__(self, model: str | None = None, user_id: str = "user", **kwargs):
        super().__init__(**kwargs)
        self.model_name = model or os.environ.get("VS_WHISPER_MODEL", "tiny.en")
        self.user_id = user_id
        self._buf = bytearray()
        self._rate = 16000
        self.last_latency_ms: float | None = None
        self.transcripts: list[str] = []

    def _transcribe(self, audio: np.ndarray) -> str:
        segs, _ = load_model(self.model_name).transcribe(
            audio, language="en", beam_size=1, vad_filter=False, condition_on_previous_text=False)
        return " ".join(s.text.strip() for s in segs).strip()

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, InputAudioRawFrame):
            self._rate = frame.sample_rate
            self._buf.extend(frame.audio)
            return  # audio is consumed here; downstream gets text
        if isinstance(frame, (VADUserStoppedSpeakingFrame, UserStoppedSpeakingFrame)) and self._buf:
            t0 = time.perf_counter()
            audio = to_16k(bytes(self._buf), self._rate)
            self._buf.clear()
            text = await asyncio.to_thread(self._transcribe, audio)
            if text:
                ts = datetime.now(timezone.utc).isoformat()
                await self.push_frame(TranscriptionFrame(text=text, user_id=self.user_id, timestamp=ts), direction)
                self.last_latency_ms = (time.perf_counter() - t0) * 1000.0
                self.transcripts.append(text)
        await self.push_frame(frame, direction)
