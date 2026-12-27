"""Real local TTS for whisper_loop: Piper (CPU) streaming audio frames, barge-in aware.

Optional: used only when piper-tts imports and the voice file exists (see loop.make_tts).
For each reply TextFrame it pushes TTSStartedFrame, then TTSAudioRawFrame chunks (20 ms)
as Piper yields each sentence, then TTSStoppedFrame. Audio goes straight out as frames,
never to disk. An InterruptionFrame stops it at the next 20 ms chunk and applies the same
cancel-by-turn rule as StubTTS. first_audio_ms = reply text received -> first audio frame pushed.
"""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
import math
import os
import sys
import threading
import time
from pathlib import Path

from piper import PiperVoice
from pipecat.frames.frames import (
    CancelFrame,
    EndFrame,
    Frame,
    InterimTranscriptionFrame,
    InterruptionFrame,
    TextFrame,
    TranscriptionFrame,
    TTSAudioRawFrame,
    TTSStartedFrame,
    TTSStoppedFrame,
    UserStartedSpeakingFrame,
    VADUserStartedSpeakingFrame,
)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor

from loop_profile import setting, stage_mark

VOICE = Path(__file__).resolve().parents[2] / ".models" / "piper" / "en_US-lessac-low.onnx"
_CACHE: dict[str, PiperVoice] = {}
_CACHE_LOCK = threading.Lock()
_VOICE_LOCKS: dict[str, threading.Lock] = {}
TURN_SRC_KEY = "vs_turn_src_id"
PREFIX = "[whisper-llm] "
# Small sink pre-buffer lead when pace=True so the next 20 ms chunk arrives before
# PlaybackRef.play_end despite asyncio.sleep wake jitter (eliminates zero micro-gaps).
_PACE_LEAD_S = 0.004
_MAX_SAMPLE_RATE = 1_000_000
_MAX_TEXT_CHARS = 32_768
_MAX_CHUNK_BYTES = 10 * 1024 * 1024


def _valid_cut_id(val: object) -> int | None:
    if isinstance(val, bool):
        return None
    if isinstance(val, int):
        return val if 0 <= val <= sys.maxsize else None
    if isinstance(val, float) and math.isfinite(val):
        iv = int(val)
        return iv if 0 <= iv <= sys.maxsize else None
    return None


def _valid_sample_rate(val: object) -> int | None:
    if isinstance(val, bool):
        return None
    if isinstance(val, int):
        rate_i = val
    elif isinstance(val, float) and math.isfinite(val):
        rate_i = int(val)
    else:
        return None
    return rate_i if 1 <= rate_i <= _MAX_SAMPLE_RATE else None


def _pcm16_bytes(data: object) -> bytes:
    if isinstance(data, bytes):
        raw = data
    elif isinstance(data, bytearray):
        raw = bytes(data)
    elif isinstance(data, memoryview):
        try:
            raw = data.cast("B").tobytes()
        except (TypeError, ValueError):
            try:
                raw = data.tobytes()
            except (TypeError, ValueError):
                return b""
    else:
        return b""
    return raw[:-1] if (len(raw) & 1) else raw


def _meta_dict(frame: object) -> Mapping:
    meta = getattr(frame, "metadata", None)
    return meta if isinstance(meta, Mapping) else {}


_MAX_PATH_CHARS = 4096


def _validate_path_str(raw: str, label: str) -> Path:
    if len(raw) > _MAX_PATH_CHARS:
        raise ValueError(f"{label} exceeds {_MAX_PATH_CHARS} characters (len={len(raw)})")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in raw):
        raise ValueError(f"{label} contains ASCII control characters: {raw!r}")
    return Path(raw)


def _resolve_voice_path(voice_path: Path | str | None = None) -> Path:
    if isinstance(voice_path, (bytes, bytearray, memoryview)):
        raise ValueError("voice_path must be a Path or str, not bytes")
    if isinstance(voice_path, Path):
        return _validate_path_str(str(voice_path), "voice_path")
    if isinstance(voice_path, str) and voice_path.strip():
        return _validate_path_str(voice_path.strip(), "voice_path")
    env_voice = (os.environ.get("VS_PIPER_VOICE") or "").strip()
    return _validate_path_str(env_voice, "VS_PIPER_VOICE") if env_voice else VOICE


def voice_available(path: Path | str | None = None) -> bool:
    try:
        return _resolve_voice_path(path).is_file()
    except (ValueError, OSError):
        return False


def _lock_for(path: Path | str | None = None) -> threading.Lock:
    key = str(_resolve_voice_path(path))
    with _CACHE_LOCK:
        lock = _VOICE_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _VOICE_LOCKS[key] = lock
        return lock


def tts_threads() -> int:
    """Piper ONNX intra-op threads: VS_TTS_THREADS (1..64) if set, else 0 = onnxruntime default."""
    v = (setting("VS_TTS_THREADS") or "").strip()
    if v.isascii() and v.isdigit() and 0 < int(v) <= 64:
        return int(v)
    return 0


def load_voice(path: Path | str | None = None) -> PiperVoice:
    resolved = _resolve_voice_path(path)
    key = str(resolved)
    with _CACHE_LOCK:
        if key not in _CACHE:
            _CACHE[key] = PiperVoice.load(key)
            n = tts_threads()
            if n:
                # Cycle 821: rebuild the ONNX session with a thread cap (onnxruntime default = all cores).
                import onnxruntime
                so = onnxruntime.SessionOptions()
                so.intra_op_num_threads = n
                so.inter_op_num_threads = 1
                _CACHE[key].session = onnxruntime.InferenceSession(
                    key, sess_options=so, providers=["CPUExecutionProvider"])
        if key not in _VOICE_LOCKS:
            _VOICE_LOCKS[key] = threading.Lock()
        return _CACHE[key]


class PiperTTS(FrameProcessor):
    def __init__(self, voice_path: Path | str | None = None, pace: bool = False, **kwargs):
        """pace=True schedules chunks at 1.0x real time (playback-rate sink stand-in, used by probes);
        live, the output transport does the pacing."""
        super().__init__(**kwargs)
        self.pace = bool(pace)
        self.voice_path = _resolve_voice_path(voice_path)
        self.speaking = False
        self.cut_below_id = 0
        self.dropped_replies = 0
        self.vad_dropped = 0
        self._gen = 0
        self.first_audio_ms: list[float] = []
        self.first_audio_t: list[float] = []
        self.chunks_pushed = 0
        self.errors = 0

    def reset(self, cut_below_id: int = 0) -> None:
        """Synchronously abort active synthesis and drop pre-disconnect turns."""
        self.speaking = False
        self._gen += 1
        cut = _valid_cut_id(cut_below_id)
        if cut is not None and cut > self.cut_below_id:
            self.cut_below_id = cut

    async def _speak(self, text: str, gen: int, direction: FrameDirection, src_id: int | None = None):
        t0 = time.perf_counter()
        stage_mark("tts_start", src_id)
        if os.environ.get("VS_TTS_TEXT_TRACE") == "1":  # cycle 867: bot text per clause, for echo-vs-real content analysis
            from loguru import logger as _lg
            _lg.debug(f"VS-TTS text src={src_id} t={t0:.3f} text={text!r}")
        it = None
        started_pushed = False
        stopped_pushed = False
        voice_lock = _lock_for(self.voice_path)

        def _next_chunk(iterator):
            with voice_lock:
                return next(iterator, None)

        def _close_iter(iterator):
            close = getattr(iterator, "close", None)
            if callable(close):
                with voice_lock:
                    try:
                        close()
                    except Exception:
                        pass

        try:
            if gen != self._gen:
                return
            loop = asyncio.get_running_loop()
            voice = await loop.run_in_executor(None, load_voice, self.voice_path)
            if gen != self._gen:
                return
            with voice_lock:
                it = iter(voice.synthesize(text))
            first = True
            pace_end: float | None = None
            started = TTSStartedFrame()
            if src_id is not None:
                started.metadata[TURN_SRC_KEY] = src_id
            await self.push_frame(started, direction)
            started_pushed = True
            while gen == self._gen:
                chunk = await loop.run_in_executor(None, _next_chunk, it)
                if gen != self._gen:
                    return
                if chunk is None:
                    break
                data = _pcm16_bytes(getattr(chunk, "audio_int16_bytes", None))
                if len(data) > _MAX_CHUNK_BYTES:
                    data = data[: (_MAX_CHUNK_BYTES & ~1)]
                rate_i = _valid_sample_rate(getattr(chunk, "sample_rate", None))
                if not data or rate_i is None:
                    continue
                step = max(2, (rate_i * 20 // 1000) * 2)
                for i in range(0, len(data), step):
                    if gen != self._gen:
                        return  # barge-in: stop mid-sentence
                    sub = data[i:i + step]
                    if not sub:
                        continue
                    now = time.perf_counter()
                    audio_frame = TTSAudioRawFrame(audio=sub, sample_rate=rate_i, num_channels=1)
                    if src_id is not None:
                        audio_frame.metadata[TURN_SRC_KEY] = src_id
                    await self.push_frame(audio_frame, direction)
                    self.chunks_pushed += 1
                    if first:
                        stage_mark("tts_first_audio", src_id)
                        self.first_audio_ms.append(max(0.0, (now - t0) * 1000.0))
                        self.first_audio_t.append(now)
                        first = False
                    if self.pace:
                        dur = len(sub) / (rate_i * 2)
                        # Anchor to PlaybackRef's contiguous end when on schedule; re-anchor
                        # to now if synthesis stalled past pace_end so we never burst-dump.
                        base = now if pace_end is None or now > pace_end else pace_end
                        pace_end = base + dur
                        wait = pace_end - _PACE_LEAD_S - time.perf_counter()
                        if wait > 0:
                            await asyncio.sleep(wait)
                    else:
                        await asyncio.sleep(0)
            if gen == self._gen:
                self.speaking = False
                stopped = TTSStoppedFrame()
                if src_id is not None:
                    stopped.metadata[TURN_SRC_KEY] = src_id
                await self.push_frame(stopped, direction)
                stopped_pushed = True
        except Exception:
            self.errors += 1
            if started_pushed and not stopped_pushed and gen == self._gen:
                self.speaking = False
                stopped = TTSStoppedFrame()
                if src_id is not None:
                    stopped.metadata[TURN_SRC_KEY] = src_id
                try:
                    await self.push_frame(stopped, direction)
                    stopped_pushed = True
                except Exception:
                    pass
            raise
        finally:
            if it is not None:
                _close_iter(it)
            if gen == self._gen:
                self.speaking = False

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, (CancelFrame, EndFrame)):
            fid = _valid_cut_id(getattr(frame, "id", None))
            self.reset(fid or 0)
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, InterruptionFrame):
            self.speaking = False
            self._gen += 1
            fid = _valid_cut_id(getattr(frame, "id", None))
            if fid is not None and fid > self.cut_below_id:
                self.cut_below_id = fid
            await self.push_frame(frame, direction)
            return
        if (
            isinstance(frame, (VADUserStartedSpeakingFrame, UserStartedSpeakingFrame))
            and direction == FrameDirection.DOWNSTREAM
        ):
            was_speaking = self.speaking
            if was_speaking:
                self.speaking = False
                self._gen += 1
                self.vad_dropped += 1
            fid = _valid_cut_id(getattr(frame, "id", None))
            if fid is not None and fid > self.cut_below_id:
                self.cut_below_id = fid
            if was_speaking:
                await self.push_frame(TTSStoppedFrame(), direction)
            await self.push_frame(frame, direction)
            return
        if (
            direction == FrameDirection.DOWNSTREAM
            and isinstance(frame, TextFrame)
            and not isinstance(frame, (InterimTranscriptionFrame, TranscriptionFrame))
        ):
            raw_src = _meta_dict(frame).get(TURN_SRC_KEY)
            src = _valid_cut_id(raw_src)
            fid = _valid_cut_id(getattr(frame, "id", None))
            if (src is not None and src < self.cut_below_id) or (
                src is None and ((fid is not None and fid < self.cut_below_id) or (fid is None and self.cut_below_id > 0))
            ):
                self.dropped_replies += 1
                return
            raw_text = frame.text if isinstance(frame.text, str) else ""
            text = raw_text[len(PREFIX):] if raw_text.startswith(PREFIX) else raw_text
            if len(text) > _MAX_TEXT_CHARS:
                text = text[:_MAX_TEXT_CHARS]
            if not text.strip():
                await self.push_frame(frame, direction)
                return
            self.speaking = True
            self._gen += 1
            gen = self._gen
            await self.push_frame(frame, direction)
            if gen != self._gen:
                return
            await self._speak(text, gen, direction, src_id=src)
            return
        await self.push_frame(frame, direction)

    async def cleanup(self):
        self.reset()
        await super().cleanup()
