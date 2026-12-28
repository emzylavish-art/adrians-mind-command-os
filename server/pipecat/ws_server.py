"""Live duplex WebSocket audio server for Voice Stream Pipecat primary path.

Wires pipecat's SingleClientWebsocketServerTransport with a raw-PCM + JSON Speak State
serializer:
- Inbound binary frames: raw PCM16 mono bytes -> InputAudioRawFrame (no disk writes).
  Supports narrowband/phone-width wire sample rates (e.g. 8 kHz) by resampling to the
  internal pipeline sample rate (16 kHz) in memory.
- Inbound JSON text frames:
    {"type": "bargein"} | {"type": "interrupt"} -> InterruptionFrame (instant barge-in)
    {"type": "pipeline.mode", "mode": "pipecat"|"whisper_loop"|"xai_realtime"} -> runtime mode switch (cuts active TTS + announces new pipeline.mode)
    {"type": "wire.config", "sample_rate": 8000|16000} -> dynamic per-connection PCM16 wire resampler negotiation (acks with {"type": "wire.config", "sample_rate": ...})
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
import math
import os
import sys
import time

from loguru import logger
from pathlib import Path
from collections import deque
from collections.abc import Mapping, MutableMapping, Sequence
from types import MappingProxyType
from typing import Any, Callable, List

import numpy as np
from pipecat.frames.frames import (
    BotStartedSpeakingFrame,
    CancelFrame,
    ClientConnectedFrame,
    EndFrame,
    Frame,
    InputAudioRawFrame,
    InterruptionFrame,
    OutputAudioRawFrame,
    OutputTransportMessageFrame,
    OutputTransportMessageUrgentFrame,
    TranscriptionFrame,
    TTSAudioRawFrame,
    TTSStartedFrame,
    TTSStoppedFrame,
    VADUserStartedSpeakingFrame,
    VADUserStoppedSpeakingFrame,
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
SUPPORTED_WIRE_SAMPLE_RATES = frozenset({8000, 16000})

from pipeline import StubLLM, StubSTT, StubTTS  # noqa: E402
from speak_state_bridge import PIPELINE_MODES, SpeakStateBridge  # noqa: E402


_MAX_PENDING_BARGEIN_IDS = 64
_MAX_PENDING_SPEAK_EVENTS = 256
_MAX_RESAMPLE_OUT_SAMPLES = 16000 * 600
_MAX_INBOUND_PCM_BYTES = 1_048_576
_MAX_INBOUND_JSON_CHARS = 65_536
_MAX_TEXT_CHARS = 32_768
_MAX_BARGEIN_ID_CHARS = 256
_MAX_USER_ID_CHARS = 128
_MAX_TIMESTAMP_CHARS = 64


def _is_pos_int(val: Any) -> bool:
    return isinstance(val, int) and not isinstance(val, bool) and 0 < val <= sys.maxsize


def _has_control_chars(val: str) -> bool:
    return any(ord(ch) < 32 or ord(ch) == 127 for ch in val)


def _to_finite_float(val: Any) -> float | None:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        return None
    try:
        f = float(val)
    except OverflowError:
        return None
    return f if math.isfinite(f) else None


def _safe_bytes(data: Any) -> bytes | None:
    if isinstance(data, bytes):
        return data
    if isinstance(data, bytearray):
        return bytes(data)
    if isinstance(data, memoryview):
        try:
            return data.tobytes()
        except ValueError:
            return None
    return None


def _audio_nbytes(audio: Any) -> int:
    if isinstance(audio, (bytes, bytearray)):
        return len(audio)
    if isinstance(audio, memoryview):
        try:
            return audio.nbytes
        except ValueError:
            return 0
    return 0


def _valid_frame_id(val: Any) -> int | None:
    if isinstance(val, int) and not isinstance(val, bool) and val >= 0:
        return val
    return None


def _parse_nonneg_int_env(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw or not raw.isascii():
        return default
    try:
        v = int(raw)
    except ValueError:
        return default
    return v if 0 <= v <= sys.maxsize else default


_DT_SPAN_VALS_MAX = 400  # cycle 858: cap on per-frame dt_rms values logged per speaking span


_DT_WHYSEQ_TAIL = 60
_DT_WHY_LETTERS = {"corr": "c", "noerl": "n", "nolag": "g", "lvl": "l", "low": "w"}


def _dt_why_letter(dt_rms, meta, min_rms):
    """Cycle 895: one letter per frame for the dt trace: '#' stamped >= min_rms, '+' stamped below it,
    else the echo_cancel vs_dt_why reason (c corr, n noerl, g nolag, l lvl, w low, m no meta/unknown)."""
    if dt_rms is not None:
        return "#" if dt_rms >= min_rms else "+"
    why = meta.get("vs_dt_why") if isinstance(meta, Mapping) else None
    return _DT_WHY_LETTERS.get(why, "m") if isinstance(why, str) else "m"


def _parse_nonneg_float_env_c835(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        val = float(raw)
    except ValueError:
        return default
    return val if (math.isfinite(val) and val >= 0.0) else default


def _parse_pos_finite_float_env(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw or not raw.isascii():
        return default
    try:
        v = float(raw)
    except ValueError:
        return default
    return v if math.isfinite(v) and v > 0.0 else default


def _safe_clock(clock: Callable[[], float]) -> float:
    try:
        raw = clock()
    except Exception:
        return time.monotonic()
    val = _to_finite_float(raw)
    return val if val is not None else time.monotonic()


def resample_pcm16_mono(raw: bytes, src_sr: int, dst_sr: int) -> bytes:
    """In-memory anti-aliased polyphase PCM16 mono resampler (zero disk writes).

    Uses libsoxr HQ one-shot polyphase resampling (~46 dB out-of-band rejection,
    0 ms stream buffering delay, ~0.036 ms per 20 ms chunk) with linear fallback.
    """
    buf = _safe_bytes(raw)
    if not buf:
        return b""
    if (
        not _is_pos_int(src_sr)
        or not _is_pos_int(dst_sr)
        or src_sr == dst_sr
    ):
        return buf
    n_in = len(buf) // 2
    if n_in == 0:
        return b""
    if n_in * dst_sr > _MAX_RESAMPLE_OUT_SAMPLES * src_sr:
        return b""
    samples_i16 = np.frombuffer(buf[: n_in * 2], dtype=np.int16)
    if _soxr is not None and n_in >= 4:
        try:
            out_i16 = _soxr.resample(samples_i16, src_sr, dst_sr, quality="HQ")
            return np.asarray(out_i16, dtype=np.int16).tobytes()
        except (ValueError, OverflowError):
            return b""
    samples = samples_i16.astype(np.float32)
    n_out = max(1, int(round(n_in * dst_sr / src_sr)))
    if n_in == 1:
        out = np.full(n_out, samples[0], dtype=np.float32)
    else:
        x_old = np.arange(n_in, dtype=np.float64)
        x_new = np.linspace(0.0, n_in - 1, n_out, dtype=np.float64)
        out = np.interp(x_new, x_old, samples)
    return np.clip(np.rint(out), -32768, 32767).astype(np.int16).tobytes()


class StreamResamplerPCM16:
    """Stateful low-delay rational PCM16 mono resampler for the inbound wire path (cycle 787).

    Per-chunk one-shot resampling restarts the filter every 20 ms and leaves chunk-boundary
    artifacts (8k->16k: >4 kHz band ~50 dB above a continuous stream). This keeps filter history
    across chunks with a 49-tap (8k->16k) Kaiser windowed-sinc: ~1.5 ms group delay, no lookahead
    buffering (soxr ResampleStream HQ holds ~75 ms). numpy only, in memory.
    """

    def __init__(self, src_sr: int, dst_sr: int, taps_per_phase: int = 24, beta: float = 8.0):
        if not _is_pos_int(src_sr) or not _is_pos_int(dst_sr):
            raise ValueError(f"sample rates must be positive ints, got {src_sr!r}, {dst_sr!r}")
        g = math.gcd(src_sr, dst_sr)
        self.src_sr, self.dst_sr = src_sr, dst_sr
        self.L, self.M = dst_sr // g, src_sr // g
        n = (int(taps_per_phase) * max(self.L, self.M)) | 1
        fc = 0.9 / max(self.L, self.M)
        k = np.arange(n) - (n - 1) / 2.0
        h = fc * np.sinc(fc * k) * np.kaiser(n, beta)
        self.h = h / h.sum() * self.L
        self.delay_ms = ((n - 1) / 2.0) / (src_sr * self.L) * 1000.0
        self.reset()

    def reset(self) -> None:
        self._hist = np.zeros(len(self.h) - 1, dtype=np.float64)
        self._phase = 0

    def process(self, raw: bytes) -> bytes:
        buf = _safe_bytes(raw)
        n_in = len(buf) // 2
        if n_in == 0:
            return b""
        x = np.frombuffer(buf[: n_in * 2], dtype=np.int16).astype(np.float64)
        if self.L == 1 and self.M == 1:
            return buf[: n_in * 2]
        up = np.zeros(n_in * self.L, dtype=np.float64)
        up[:: self.L] = x
        full = np.concatenate([self._hist, up])
        y = np.convolve(full, self.h, mode="valid")
        self._hist = full[len(full) - (len(self.h) - 1):]
        out = y[self._phase:: self.M]
        self._phase = (self._phase - len(up)) % self.M
        return np.clip(np.rint(out), -32768, 32767).astype(np.int16).tobytes()


def _wire_stream_resample_enabled() -> bool:
    # Default ON since cycle 788 (3G accurate A/B: plural kept 3/3 on vs 0/3 off, same seeds).
    # VS_WIRE_STREAM_RESAMPLE=0 restores the per-chunk one-shot soxr path.
    return os.environ.get("VS_WIRE_STREAM_RESAMPLE", "").strip() != "0"


def _wire_sample_clock_enabled() -> bool:
    # Stamp inbound mic frames with a sample-count capture clock (cycle 793, opt-in A/B).
    return os.environ.get("VS_WIRE_SAMPLE_CLOCK", "").strip() == "1"


_SEQ_MAX_FILL = 25  # at most 25 lost chunks (500 ms at 20 ms) zero-filled per gap


def _wire_seq_enabled() -> bool:
    # Opt-in wire sequence headers for every connection (cycle 795); clients may also send wire.config seq=true.
    return os.environ.get("VS_WIRE_SEQ", "").strip() == "1"


def _wire_sample_clock_snap_s() -> float:
    # Loss re-anchor window for SampleClockStamp, seconds of audio (cycle 794, opt-in; 0 = off).
    try:
        v = float(os.environ.get("VS_WIRE_SAMPLE_CLOCK_SNAP_S", "0") or 0)
    except ValueError:
        return 0.0
    return v if math.isfinite(v) and 0.0 <= v <= 10.0 else 0.0


class SampleClockStamp:
    """De-jittered capture clock for wire PCM: anchor + received_samples / sr.

    The anchor tracks the minimum of (arrival - samples/sr), i.e. the least-delayed packet, so
    capture_end_t never exceeds arrival (no future PlaybackRef reads). It may rise by at most
    leak_s_per_s seconds per second of audio, so lost packets (which permanently shift arrival
    vs sample count) are re-absorbed slowly instead of re-introducing per-frame jitter.
    """

    def __init__(self, leak_s_per_s: float = 0.005, snap_window_s: float = 0.0):
        if not math.isfinite(leak_s_per_s) or leak_s_per_s < 0.0:
            raise ValueError("leak_s_per_s must be finite and >= 0")
        if not math.isfinite(snap_window_s) or snap_window_s < 0.0:
            raise ValueError("snap_window_s must be finite and >= 0")
        self.leak = float(leak_s_per_s)
        # Loss snap (cycle 794): a dropped packet permanently shifts arrival vs sample count, so
        # every later stamp runs early by the lost audio. Over each snap_window_s of audio, track the
        # smallest (est - anchor); jitter keeps that minimum near 0, a loss lifts it. If it stays > 0
        # for a whole window, re-anchor by it at once. 0 disables (cycle 793 behaviour).
        self.snap_window = float(snap_window_s)
        self.snaps = 0
        self.reset()

    def reset(self) -> None:
        self.anchor: float | None = None
        self.total = 0
        self.sr: int | None = None
        self._win_min: float | None = None
        self._win_t = 0.0

    def stamp(self, n_samples: int, sr: int, now: float) -> float:
        if sr <= 0 or n_samples < 0 or not math.isfinite(now):
            return now
        if self.sr != sr:
            self.reset()
            self.sr = sr
        self.total += n_samples
        pos = self.total / float(sr)
        est = now - pos
        dur = n_samples / float(sr)
        if self.anchor is None or est < self.anchor:
            self.anchor = est
            self._win_min = 0.0
        else:
            self.anchor += min(est - self.anchor, self.leak * dur)
            if self.snap_window > 0.0:
                ex = est - self.anchor
                self._win_min = ex if self._win_min is None else min(self._win_min, ex)
        if self.snap_window > 0.0:
            self._win_t += dur
            if self._win_t >= self.snap_window:
                if self._win_min is not None and self._win_min > 0.0:
                    self.anchor += self._win_min
                    self.snaps += 1
                self._win_min = None
                self._win_t = 0.0
        return min(now, self.anchor + pos)


def _wire_stream_resample_out_enabled() -> bool:
    # Outbound (TTS -> wire, wire -> echo reference) stateful resampling; opt-in (cycle 789).
    return os.environ.get("VS_WIRE_STREAM_RESAMPLE_OUT", "").strip() == "1"


def _stream_get(cur: "StreamResamplerPCM16 | None", src: int, dst: int) -> "StreamResamplerPCM16":
    if cur is None or cur.src_sr != src or cur.dst_sr != dst:
        return StreamResamplerPCM16(src, dst)
    return cur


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
        if not _is_pos_int(input_sample_rate):
            raise ValueError(f"input_sample_rate must be a positive int, got {input_sample_rate!r}")
        if not _is_pos_int(input_channels):
            raise ValueError(f"input_channels must be a positive int, got {input_channels!r}")
        resolved_pipe_sr = input_sample_rate if pipeline_sample_rate is None else pipeline_sample_rate
        if not _is_pos_int(resolved_pipe_sr):
            raise ValueError(f"pipeline_sample_rate must be a positive int, got {pipeline_sample_rate!r}")
        if output_sample_rate is not None and not _is_pos_int(output_sample_rate):
            raise ValueError(f"output_sample_rate must be a positive int or None, got {output_sample_rate!r}")
        self._default_input_sample_rate = input_sample_rate
        self._default_output_sample_rate = output_sample_rate
        self.input_sample_rate = input_sample_rate
        self.input_channels = input_channels
        self.pipeline_sample_rate = resolved_pipe_sr
        self.output_sample_rate = output_sample_rate
        self._pending_bargein_ids: list[str] = []
        self.on_audio_out: Callable[[bytes, int], None] | None = None
        self.on_interruption: Callable[[], None] | None = None
        self.on_wire_config: Callable[[int], None] | None = None
        self.get_mode: Callable[[], str] | None = None
        self._pending_mode: str | None = None
        self._session_epoch: int = 0
        self._in_stream: StreamResamplerPCM16 | None = None
        self._cap_clock = SampleClockStamp(snap_window_s=_wire_sample_clock_snap_s())
        # Opt-in wire sequence numbers (cycle 795): 4-byte LE uint32 before each binary PCM chunk.
        self._seq_mode = False
        self._seq_next: int | None = None
        self.seq_gaps_filled = 0
        self.seq_stale_dropped = 0
        self._out_stream: StreamResamplerPCM16 | None = None
        self._ref_stream: StreamResamplerPCM16 | None = None

    def _outbound_resample(self, raw: bytes, src: int, dst: int, which: str) -> bytes:
        if not _wire_stream_resample_out_enabled():
            return resample_pcm16_mono(raw, src, dst)
        if which == "ref":
            st = self._ref_stream = _stream_get(self._ref_stream, src, dst)
        else:
            st = self._out_stream = _stream_get(self._out_stream, src, dst)
        return st.process(raw)

    def _reset_outbound_streams(self) -> None:
        self._out_stream = None
        self._ref_stream = None

    def _seq_unwrap(self, raw: bytes) -> bytes:
        """Strip the 4-byte sequence header; zero-fill lost chunks so the sample timeline holds.

        Lost audio is replaced by silence of the same chunk length (capped at _SEQ_MAX_FILL chunks), so
        capture clocks and the echo canceller stay aligned. Stale or duplicate chunks are dropped.
        """
        if len(raw) <= 4:
            return b""
        seq = int.from_bytes(raw[:4], "little")
        body = raw[4:]
        exp = self._seq_next
        if exp is not None and seq < exp:
            self.seq_stale_dropped += 1
            return b""
        gap = 0 if exp is None else seq - exp
        self._seq_next = seq + 1
        if gap > 0:
            fill = min(gap, _SEQ_MAX_FILL)
            self.seq_gaps_filled += fill
            if len(body) * (fill + 1) <= _MAX_INBOUND_PCM_BYTES:
                body = bytes(len(body) * fill) + body
        return body

    def _inbound_resample(self, raw: bytes, in_sr: int, out_sr: int) -> bytes:
        if not _wire_stream_resample_enabled():
            return resample_pcm16_mono(raw, in_sr, out_sr)
        st = self._in_stream
        if st is None or st.src_sr != in_sr or st.dst_sr != out_sr:
            st = self._in_stream = StreamResamplerPCM16(in_sr, out_sr)
        return st.process(raw)

    def reset_session(self) -> None:
        self._in_stream = None
        self._cap_clock.reset()
        self._seq_next = None
        self._reset_outbound_streams()
        self._session_epoch += 1
        self._pending_bargein_ids.clear()
        self._pending_mode = None
        self.input_sample_rate = self._default_input_sample_rate
        self.output_sample_rate = self._default_output_sample_rate

    async def serialize(self, frame: Frame) -> str | bytes | None:
        if self.should_ignore_frame(frame):
            return None
        frame_meta = getattr(frame, "metadata", None)
        if isinstance(frame_meta, Mapping) and "session_epoch" in frame_meta:
            frame_epoch = frame_meta.get("session_epoch")
            if (
                not isinstance(frame_epoch, int)
                or isinstance(frame_epoch, bool)
                or frame_epoch != self._session_epoch
            ):
                return None
        if isinstance(frame, OutputAudioRawFrame):
            raw = _safe_bytes(getattr(frame, "audio", None))
            if not raw:
                return None
            ch = frame.num_channels if _is_pos_int(getattr(frame, "num_channels", None)) else 1
            step = 2 * ch
            usable = len(raw) - (len(raw) % step)
            if usable <= 0:
                return None
            if usable != len(raw):
                raw = raw[:usable]
            raw_sr = getattr(frame, "sample_rate", None)
            frame_sr = raw_sr if _is_pos_int(raw_sr) else self.pipeline_sample_rate
            out_sr = self.output_sample_rate
            wire_raw = raw
            if (
                out_sr
                and frame_sr
                and frame_sr != out_sr
                and ch == 1
            ):
                wire_raw = self._outbound_resample(raw, frame_sr, out_sr, "wire")
                if not wire_raw:
                    return None
            on_audio_out = self.on_audio_out
            if callable(on_audio_out):
                try:
                    if wire_raw is not raw and out_sr:
                        # Feed EchoCancelIn's PlaybackRef the bandlimited wire-equivalent waveform
                        # (matching deserialize's wire->pipeline resample) so narrowband 8 kHz echo
                        # cancellation is not biased by out-of-band >4 kHz energy never sent on wire.
                        ref_raw = self._outbound_resample(
                            wire_raw, out_sr, self.pipeline_sample_rate, "ref"
                        )
                        if ref_raw:
                            on_audio_out(ref_raw, self.pipeline_sample_rate)
                    else:
                        on_audio_out(raw, frame_sr)
                except Exception:
                    pass
            return wire_raw
        if isinstance(frame, InterruptionFrame):
            self._reset_outbound_streams()  # drop pre-interrupt TTS filter history
            on_interruption = self.on_interruption
            if callable(on_interruption):
                try:
                    on_interruption()
                except Exception:
                    pass
            meta = getattr(frame, "metadata", None)
            is_meta_map = isinstance(meta, Mapping)
            src = meta.get("source") if is_meta_map else None
            if src == "disconnect":
                return None
            payload: dict[str, Any] = {"type": "interrupted"}
            if src:
                src_s = str(src)
                if not _has_control_chars(src_s):
                    payload["source"] = src_s
            elif is_meta_map and "bargein_id" in meta:
                bid = meta.get("bargein_id")
                if isinstance(bid, str) and bid and not _has_control_chars(bid):
                    payload["id"] = bid
                    try:
                        self._pending_bargein_ids.remove(bid)
                    except ValueError:
                        pass
            elif self._pending_bargein_ids:
                payload["id"] = self._pending_bargein_ids.pop(0)
            return json.dumps(payload, allow_nan=False)
        if isinstance(frame, (OutputTransportMessageFrame, OutputTransportMessageUrgentFrame)):
            msg = frame.message
            if (
                isinstance(msg, Mapping)
                and msg.get("type") == "pipeline.mode"
                and msg.get("mode") == self._pending_mode
            ):
                self._pending_mode = None
            try:
                payload_msg = _normalize_json_mappings(msg) if isinstance(msg, Mapping) and not isinstance(msg, dict) else msg
                return json.dumps(payload_msg, allow_nan=False)
            except (TypeError, ValueError):
                return None
        return None

    async def deserialize(self, data: str | bytes) -> Frame | None:
        if isinstance(data, (bytes, bytearray, memoryview)):
            raw = _safe_bytes(data)
            if not raw or len(raw) > _MAX_INBOUND_PCM_BYTES:
                return None
            if self._seq_mode or _wire_seq_enabled():
                raw = self._seq_unwrap(raw)
                if not raw:
                    return None
            step = 2 * self.input_channels
            usable = len(raw) - (len(raw) % step)
            if usable <= 0:
                return None
            if usable != len(raw):
                raw = raw[:usable]
            in_sr = self.input_sample_rate
            out_sr = self.pipeline_sample_rate
            t_cap = None
            if _wire_sample_clock_enabled():
                t_cap = self._cap_clock.stamp(usable // step, in_sr, time.perf_counter())
            if in_sr != out_sr and self.input_channels == 1:
                raw = self._inbound_resample(raw, in_sr, out_sr)
                if not raw:
                    return None
            fr = InputAudioRawFrame(
                audio=raw,
                sample_rate=out_sr,
                num_channels=self.input_channels,
            )
            if t_cap is not None:
                fr.metadata["capture_end_t"] = t_cap
            return fr
        if isinstance(data, str):
            if len(data) > _MAX_INBOUND_JSON_CHARS:
                return None
            try:
                msg = json.loads(data)
            except (json.JSONDecodeError, RecursionError):
                return None
            if not isinstance(msg, dict):
                return None
            mtype = msg.get("type")
            if mtype in ("bargein", "interrupt"):
                bid = msg.get("id")
                if isinstance(bid, str):
                    bid_s = bid.strip()
                elif isinstance(bid, int) and not isinstance(bid, bool):
                    bid_s = str(bid)
                elif isinstance(bid, float) and math.isfinite(bid):
                    bid_s = str(bid)
                else:
                    bid_s = ""
                if len(bid_s) > _MAX_BARGEIN_ID_CHARS or _has_control_chars(bid_s):
                    bid_s = ""
                if bid_s:
                    if len(self._pending_bargein_ids) >= _MAX_PENDING_BARGEIN_IDS:
                        self._pending_bargein_ids.pop(0)
                    self._pending_bargein_ids.append(bid_s)
                inter = InterruptionFrame()
                inter.metadata["bargein_id"] = bid_s
                inter.metadata["session_epoch"] = self._session_epoch
                return inter
            if mtype == "pipeline.mode":
                new_mode = msg.get("mode")
                if not isinstance(new_mode, str) or new_mode not in PIPELINE_MODES:
                    return None
                get_mode = self.get_mode
                current_mode: str | None = None
                if callable(get_mode):
                    try:
                        cm = get_mode()
                        if isinstance(cm, str):
                            current_mode = cm
                    except Exception:
                        current_mode = None
                if (
                    self._pending_mode is not None
                    and current_mode == self._pending_mode
                ):
                    self._pending_mode = None
                effective_mode = (
                    self._pending_mode
                    if self._pending_mode is not None
                    else current_mode
                )
                if effective_mode is not None and new_mode == effective_mode:
                    return None
                self._pending_mode = new_mode
                inter = InterruptionFrame()
                inter.metadata["source"] = "mode_switch"
                inter.metadata["mode"] = new_mode
                inter.metadata["session_epoch"] = self._session_epoch
                return inter
            if mtype == "wire.config":
                if msg.get("seq") is True and not self._seq_mode:
                    self._seq_mode = True
                    self._seq_next = None
                sr = msg.get("sample_rate")
                if not isinstance(sr, int) or isinstance(sr, bool) or sr not in SUPPORTED_WIRE_SAMPLE_RATES:
                    return None
                effective_out_sr = (
                    self.output_sample_rate
                    if self.output_sample_rate is not None
                    else self.pipeline_sample_rate
                )
                changed = (self.input_sample_rate != sr) or (effective_out_sr != sr)
                self.input_sample_rate = sr
                self.output_sample_rate = sr
                on_wire_config = self.on_wire_config
                if changed and callable(on_wire_config):
                    try:
                        on_wire_config(sr)
                    except Exception:
                        pass
                wire_frame = OutputTransportMessageUrgentFrame(
                    message={"type": "wire.config", "sample_rate": sr}
                )
                wire_frame.metadata["session_epoch"] = self._session_epoch
                return wire_frame
            if mtype in ("text", "transcription"):
                raw_text = msg.get("text")
                if not isinstance(raw_text, str):
                    return None
                text = raw_text.strip()
                if not text or len(text) > _MAX_TEXT_CHARS:
                    return None
                raw_ts = msg.get("timestamp")
                ts_clean = raw_ts.strip() if isinstance(raw_ts, str) else ""
                ts = (
                    ts_clean
                    if ts_clean and len(ts_clean) <= _MAX_TIMESTAMP_CHARS and not _has_control_chars(ts_clean)
                    else datetime.datetime.now(datetime.timezone.utc).isoformat()
                )
                raw_uid = msg.get("user_id")
                uid_clean = raw_uid.strip() if isinstance(raw_uid, str) else ""
                uid = (
                    uid_clean
                    if uid_clean and len(uid_clean) <= _MAX_USER_ID_CHARS and not _has_control_chars(uid_clean)
                    else "ws-user"
                )
                return TranscriptionFrame(
                    text=text,
                    user_id=uid,
                    timestamp=ts,
                )
        return None


class SpeakStateForwarder(FrameProcessor):
    """Forwards SpeakStateBridge events to the WebSocket client as urgent transport messages.

    Remembers the latest pipeline.mode event and re-delivers it over the wire on every
    ClientConnectedFrame (initial connect and reconnect), because SpeakStateBridge announces
    pipeline.mode on StartFrame before any WebSocket client is attached.
    """

    def __init__(
        self,
        emit: Callable[[dict[str, Any]], None] | None = None,
        get_session_epoch: Callable[[], int] | None = None,
        **kwargs,
    ):
        super().__init__(**kwargs)
        if emit is not None and not callable(emit):
            raise TypeError("emit must be callable or None")
        if get_session_epoch is not None and not callable(get_session_epoch):
            raise TypeError("get_session_epoch must be callable or None")
        self._emit = emit
        self._get_session_epoch = get_session_epoch
        self._pending: list[dict[str, Any]] = []
        self._last_mode_event: dict[str, Any] | None = None
        self.dropped_overflow: int = 0

    def record(self, event: Mapping[str, Any]) -> None:
        if not isinstance(event, Mapping):
            return
        ev_copy = dict(event)
        emit = self._emit
        if callable(emit):
            try:
                emit(dict(ev_copy))
            except Exception:
                pass
        if ev_copy.get("type") == "pipeline.mode":
            self._last_mode_event = dict(ev_copy)
        if len(self._pending) >= _MAX_PENDING_SPEAK_EVENTS:
            drop_idx = next(
                (i for i, e in enumerate(self._pending) if e.get("type") != "pipeline.mode"),
                0,
            )
            self._pending.pop(drop_idx)
            self.dropped_overflow += 1
        self._pending.append(ev_copy)

    def drop_pending(self) -> None:
        self._pending.clear()

    def _make_msg_frame(self, ev: dict[str, Any]) -> OutputTransportMessageUrgentFrame:
        frame = OutputTransportMessageUrgentFrame(message=ev)
        if callable(self._get_session_epoch):
            try:
                epoch = self._get_session_epoch()
            except Exception:
                epoch = None
            if isinstance(epoch, int) and not isinstance(epoch, bool):
                frame.metadata["session_epoch"] = epoch
        return frame

    async def _flush(self) -> None:
        while self._pending:
            ev = self._pending.pop(0)
            try:
                await self.push_frame(
                    self._make_msg_frame(ev),
                    FrameDirection.DOWNSTREAM,
                )
            except BaseException:
                self._pending.insert(0, ev)
                raise

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, (CancelFrame, EndFrame)):
            self._pending.clear()
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, InterruptionFrame):
            meta = getattr(frame, "metadata", None)
            src = meta.get("source") if isinstance(meta, Mapping) else None
            if src == "disconnect":
                self._pending.clear()
                await self.push_frame(frame, direction)
                return
            if src == "mode_switch":
                self._pending = [ev for ev in self._pending if ev.get("type") == "pipeline.mode"]
                await self.push_frame(frame, direction)
                await self._flush()
                return
        if (
            direction == FrameDirection.DOWNSTREAM
            and isinstance(frame, ClientConnectedFrame)
            and self._last_mode_event is not None
            and not any(ev.get("type") == "pipeline.mode" for ev in self._pending)
        ):
            await self.push_frame(
                self._make_msg_frame(dict(self._last_mode_event)),
                FrameDirection.DOWNSTREAM,
            )
        await self._flush()
        await self.push_frame(frame, direction)
        await self._flush()


_MAX_PLAY_DURATION_S = 60.0
_MAX_PLAY_AHEAD_S = 120.0


class BotSpeechMonitor:
    """Tracks active bot synthesis AND real-time paced playback window for AcousticBargeIn.

    TTS engines (e.g. Piper) synthesize faster than 1.0x real-time and emit TTSStoppedFrame
    well before the output WebSocket transport finishes streaming queued audio. Tracking the
    cumulative audio duration against monotonic time keeps speaking=True for the full wire
    playback window until either playback finishes or an InterruptionFrame cuts it.
    """

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        if not callable(clock):
            raise TypeError("clock must be callable")
        self._clock = clock
        self._synthesizing: bool = False
        self._play_end: float = 0.0
        self._cut_below_id: int = 0
        self.stale_frames_ignored: int = 0

    @property
    def speaking(self) -> bool:
        return self._synthesizing or _safe_clock(self._clock) < self._play_end

    @speaking.setter
    def speaking(self, value: bool) -> None:
        if not value:
            self._synthesizing = False
            self._play_end = 0.0
        else:
            self._synthesizing = True

    def mark_interrupted(self, frame_id: int) -> None:
        self._synthesizing = False
        self._play_end = 0.0
        fid = _valid_frame_id(frame_id)
        if fid is not None and fid > self._cut_below_id:
            self._cut_below_id = fid

    def _is_stale(self, frame: Frame) -> bool:
        if self._cut_below_id <= 0:
            return False
        meta = getattr(frame, "metadata", None)
        src_id = _valid_frame_id(meta.get("vs_turn_src_id")) if isinstance(meta, Mapping) else None
        if src_id is not None:
            return src_id < self._cut_below_id
        fid = _valid_frame_id(getattr(frame, "id", None))
        return fid is None or fid < self._cut_below_id

    def on_frame(self, frame: Frame) -> bool:
        now = _safe_clock(self._clock)
        if isinstance(frame, (InterruptionFrame, CancelFrame, EndFrame)):
            self.mark_interrupted(getattr(frame, "id", 0) or 0)
            return True
        if isinstance(frame, (TTSStartedFrame, TTSAudioRawFrame, OutputAudioRawFrame, TTSStoppedFrame)):
            if self._is_stale(frame):
                self.stale_frames_ignored += 1
                return False
        if isinstance(frame, TTSStartedFrame):
            self._synthesizing = True
            self._play_end = max(self._play_end, now)
        elif isinstance(frame, (TTSAudioRawFrame, OutputAudioRawFrame)):
            nbytes = _audio_nbytes(getattr(frame, "audio", None))
            if nbytes > 0:
                raw_sr = getattr(frame, "sample_rate", None)
                raw_ch = getattr(frame, "num_channels", None)
                sr = raw_sr if _is_pos_int(raw_sr) else 16000
                ch = raw_ch if _is_pos_int(raw_ch) else 1
                dur_s = nbytes / float(2 * sr * ch)
                if math.isfinite(dur_s) and dur_s > 0.0:
                    dur_s = min(dur_s, _MAX_PLAY_DURATION_S)
                    next_end = min(max(self._play_end, now) + dur_s, now + _MAX_PLAY_AHEAD_S)
                    if math.isfinite(next_end):
                        self._play_end = next_end
        elif isinstance(frame, TTSStoppedFrame):
            self._synthesizing = False
        return True

    def on_wire_audio_out(self, n_bytes: int, sample_rate: int = 16000) -> None:
        """Keep speaking=True while transport.output() is actively streaming PCM16 on the wire.

        Re-arms speaking after a mid-utterance wire.config reset when queued TTS frames
        continue streaming at the new sample rate, while keeping speaking=False when
        wire.config arrives between turns with no subsequent wire audio.
        """
        if not _is_pos_int(n_bytes):
            return
        sr = sample_rate if _is_pos_int(sample_rate) else 16000
        dur_s = n_bytes / float(2 * sr)
        if math.isfinite(dur_s) and dur_s > 0.0:
            dur_s = min(dur_s, _MAX_PLAY_DURATION_S)
            now = _safe_clock(self._clock)
            next_end = min(now + dur_s + 0.05, now + _MAX_PLAY_AHEAD_S)
            if math.isfinite(next_end):
                self._play_end = min(max(self._play_end, next_end), now + _MAX_PLAY_AHEAD_S)


_BARGEIN_LOG = os.environ.get("VS_STAGE_LOG", "").strip() == "1"


def _mark_vad_boost() -> None:
    """Cycle 842: tell the opt-in post-barge-in VAD window (whisper_loop/vad_boost) a dt_fast fired."""
    try:
        from vad_boost import mark_bargein
    except Exception:  # noqa: BLE001
        return
    mark_bargein()


def _bargein_log(msg: str) -> None:
    """Cycle 825: barge-in trace (VS_STAGE_LOG=1) to localize turns where an interrupt did not cut playback."""
    if _BARGEIN_LOG:
        logger.debug(f"VS-BARGEIN {msg} t={time.perf_counter():.3f}")


class BotSpeechTap(FrameProcessor):
    """Pass-through tap updating BotSpeechMonitor on TTS start/audio/stop and interruptions.

    Drops stale in-flight TTS frames whose frame/turn ID predates the latest InterruptionFrame
    so neither barge-in nor mid-speech disconnect can leak stale audio to the output transport.
    """

    def __init__(self, monitor: BotSpeechMonitor, **kwargs):
        super().__init__(**kwargs)
        self.monitor = monitor

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if direction == FrameDirection.DOWNSTREAM:
            if isinstance(frame, InterruptionFrame):
                self._post_cut_logged = False
                _bargein_log(f"tap_cut dir=down id={getattr(frame, 'id', None)} src={frame.metadata.get('source')} trig={frame.metadata.get('trigger')}")
            if not self.monitor.on_frame(frame):
                return
            if (
                _BARGEIN_LOG and not getattr(self, "_post_cut_logged", True)
                and isinstance(frame, (TTSStartedFrame, TTSAudioRawFrame, OutputAudioRawFrame))
                and self.monitor._cut_below_id > 0
            ):
                self._post_cut_logged = True
                meta = getattr(frame, "metadata", None)
                src = meta.get("vs_turn_src_id") if isinstance(meta, Mapping) else None
                _bargein_log(f"post_cut_pass kind={type(frame).__name__} fid={getattr(frame, 'id', None)} src_id={src} cut_below={self.monitor._cut_below_id}")
        elif direction == FrameDirection.UPSTREAM and isinstance(frame, (InterruptionFrame, CancelFrame, EndFrame)):
            if isinstance(frame, InterruptionFrame):
                self._post_cut_logged = False
                _bargein_log(f"tap_cut dir=up id={getattr(frame, 'id', None)} src={frame.metadata.get('source')}")
            self.monitor.mark_interrupted(getattr(frame, "id", 0) or 0)
        await self.push_frame(frame, direction)


_DT_TRACE_MAX = 20000


class AcousticBargeIn(FrameProcessor):
    """Converts VADUserStartedSpeakingFrame into InterruptionFrame while bot TTS is speaking.

    Placed right after VADProcessor (upstream of STT, LLM, TTS, SpeakStateBridge, and
    transport.output()) so hands-free user speech immediately cuts active playback without
    requiring an explicit client JSON bargein control frame.
    """

    def __init__(
        self,
        monitor: BotSpeechMonitor,
        fast_dt_frames: int | None = None,
        fast_dt_min_rms: float | None = None,
        get_session_epoch: Callable[[], int] | None = None,
        **kwargs,
    ):
        super().__init__(**kwargs)
        if get_session_epoch is not None and not callable(get_session_epoch):
            raise TypeError("get_session_epoch must be callable or None")
        self.monitor = monitor
        self._get_session_epoch = get_session_epoch
        self.bargeins: int = 0
        self.fast_dt_bargeins: int = 0
        if fast_dt_frames is None:
            fast_dt_frames = _parse_nonneg_int_env("VS_ACOUSTIC_FAST_DT_FRAMES", 0)
        elif isinstance(fast_dt_frames, bool) or not isinstance(fast_dt_frames, int):
            raise ValueError(f"fast_dt_frames must be an int, got {fast_dt_frames!r}")
        if fast_dt_min_rms is None:
            fast_dt_min_rms = _parse_pos_finite_float_env("VS_ACOUSTIC_FAST_DT_MIN_RMS", 3500.0)
        else:
            rms_val = _to_finite_float(fast_dt_min_rms)
            if rms_val is None or rms_val <= 0.0:
                raise ValueError(f"fast_dt_min_rms must be a positive finite number, got {fast_dt_min_rms!r}")
            fast_dt_min_rms = rms_val
        self.fast_dt_frames: int = max(0, fast_dt_frames)
        self.fast_dt_min_rms: float = float(fast_dt_min_rms)
        self._dt_streak: int = 0
        self._dt_misses: int = 0
        self._dt_consec_hits: int = 0
        self._dt_onset_grace_used: bool = False
        # Opt-in per-frame fast-dt trace (cycle 798): (perf_counter, dt_rms or -1, streak), capped.
        self._dt_quiet: list[float] = [0.0, 0.0, 0.0, 0.0, 0.0]  # cycle 849: same, while monitor not speaking
        self._dt_span: list[float] = [0.0, 0.0, 0.0, 0.0]  # frames, max_rms, strong frames, max streak
        self._dt_span_vals: list[int] = []  # cycle 858: per-frame dt_rms for the span (-1 = no value), capped
        self._dt_span_why: dict[str, int] = {}  # cycle 861: per-span tally of echo_cancel vs_dt_why reasons
        self._dt_span_whyseq: list[str] = []  # cycle 895: per-frame reason letters (trace-only), last _DT_WHYSEQ_TAIL logged
        self._res_db_hist: deque = deque(maxlen=15)  # cycle 866: last ~300 ms of echo_cancel vs_res_db while bot speaks
        self.dt_trace: list[tuple[float, float, int]] | None = (
            [] if os.environ.get("VS_ACOUSTIC_DT_TRACE", "").strip() == "1" else None
        )
        # Cycle 835: recent double-talk RMS history so a VAD-triggered barge-in during bot speech can be
        # logged with (and optionally gated on) near-end residual energy after echo cancellation.
        self._dt_hist: deque[tuple[float, float]] = deque(maxlen=200)
        self.vad_dt_window_s: float = _parse_pos_finite_float_env("VS_ACOUSTIC_VAD_DT_WINDOW_MS", 400.0) / 1000.0
        self.vad_min_dt_rms: float = float(_parse_nonneg_float_env_c835("VS_ACOUSTIC_VAD_MIN_DT_RMS", 0.0))
        # Cycle 851 (opt-in, default 0 = off): suppress a VAD barge-in when no dt sample is in the peak window
        # but the dt history is non-empty and its newest sample is at least this old. In the logs every echo leak
        # (c841b/c845off/c850) had dt_n>=1 and dt_age 775-1019 ms; every real no-peak VAD barge-in had dt_n=0.
        self.vad_stale_dt_ms: float = float(_parse_nonneg_float_env_c835("VS_ACOUSTIC_VAD_STALE_DT_MS", 0.0))
        self.vad_stale_suppressed: int = 0
        # Cycle 856 (opt-in, default 0 = off): a dt_fast trigger also needs at least one frame in its streak at or
        # above this RMS. Survey of c847-c855 traced runs: 705 real dt_fast barge-ins min span peak 5995 (next 7467);
        # the one dt_fast echo false barge-in (c855 D r6) peaked at 4939.
        self.fast_dt_peak_min: float = float(_parse_nonneg_float_env_c835("VS_ACOUSTIC_FAST_DT_PEAK_MIN", 0.0))
        # Cycle 889 (opt-in, default 0 = off): suppress a second dt_fast emit within this many ms of the last one.
        self.fast_dt_refractory_ms: float = float(_parse_nonneg_float_env_c835("VS_ACOUSTIC_DT_REFRACTORY_MS", 0.0))
        self.fast_dt_refractory_held: int = 0
        # Cycle 891 (opt-in): a dt_fast emit inside an echo-held VAD turn means real near-end speech: un-hold it.
        self.dt_releases_echo_turn: bool = os.environ.get("VS_ACOUSTIC_DT_RELEASES_ECHO_TURN", "").strip() == "1"
        self.echo_turns_released: int = 0
        self._last_dt_fast_t: float | None = None
        # cycle 864 (opt-in, default off): hold a VAD barge-in that has no dt history at all when the bot (re)started
        # speaking less than this many ms ago (echo of a fresh TTS onset; real dt_n=0 barge-ins came 693-1365 ms in).
        self.vad_empty_dt_restart_ms: float = float(_parse_nonneg_float_env_c835("VS_ACOUSTIC_VAD_EMPTY_DT_RESTART_MS", 0.0))
        self.vad_empty_dt_suppressed: int = 0
        # cycle 871 (opt-in, default off): when a VAD start during bot speech is held as echo by one of the
        # suppression gates above, also swallow that VAD start and its matching stop so the STT never turns
        # the echo segment into a user turn (c867 D r7 / c870 C r4: vad_stale_suppressed echo became a turn).
        self.drop_echo_turn: bool = os.environ.get("VS_ACOUSTIC_DROP_ECHO_TURN", "").strip().lower() in ("1", "true", "yes", "on")
        self._echo_turn_open: bool = False
        self.echo_turns_dropped: int = 0
        self._bot_start_t: float | None = None
        self._dt_streak_peak: float = 0.0
        self._dt_peak_held: bool = False
        self.fast_dt_peak_suppressed: int = 0
        self.vad_suppressed: int = 0
        self.vad_dt_peaks: list[float | None] = []

    def recent_dt_peak(self, now: float | None = None) -> float | None:
        """Max vs_dt_rms seen in the last vad_dt_window_s, or None when no samples are available."""
        if not self._dt_hist:
            return None
        t_now = time.perf_counter() if now is None else now
        lo = t_now - self.vad_dt_window_s
        vals = [v for (t, v) in self._dt_hist if t >= lo]
        return max(vals) if vals else None

    def res_db_summary(self) -> str:
        """cycle 866: residual/mic dB over the last ~15 frames before an emit (diagnostic only)."""
        h = list(self._res_db_hist)
        if not h:
            return "res_db_n=0"
        return f"res_db_n={len(h)} res_db_mean={sum(h)/len(h):.1f} res_db_max={max(h):.1f}"

    def dt_hist_age_ms(self, now: float | None = None) -> float | None:
        """Cycle 837: ms since the newest vs_dt_rms sample, or None when the history is empty (cleared by reset)."""
        if not self._dt_hist:
            return None
        t_now = time.perf_counter() if now is None else now
        return max(0.0, (t_now - self._dt_hist[-1][0]) * 1000.0)

    def reset(self) -> None:
        self._dt_streak = 0
        self._dt_misses = 0
        self._dt_consec_hits = 0
        self._dt_onset_grace_used = False

    def _hold_echo_turn(self) -> bool:
        """cycle 871/874: opt-in; arm the echo-turn flag for this held segment. Always returns False: the held VAD
        start still flows (as before) so FasterWhisperSTT stays in sync with its buffer; the matching stop is tagged
        metadata vs_echo_turn=True and the STT discards the segment instead of transcribing it (cycle 874: swallowing
        the frames left the echo audio in the STT's rolling pre-roll, where it could leak into the next real turn)."""
        if self.drop_echo_turn:
            self._echo_turn_open = True
        return False

    def _make_acoustic_interruption(self) -> InterruptionFrame:
        inter = InterruptionFrame()
        inter.metadata["source"] = "acoustic"
        if callable(self._get_session_epoch):
            try:
                epoch = self._get_session_epoch()
            except Exception:
                epoch = None
            if isinstance(epoch, int) and not isinstance(epoch, bool):
                inter.metadata["session_epoch"] = epoch
        return inter

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, (InterruptionFrame, CancelFrame, EndFrame)):
            self.monitor.mark_interrupted(getattr(frame, "id", 0) or 0)
            self.reset()
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, BotStartedSpeakingFrame):  # cycle 864: last bot (re)start time
            self._bot_start_t = time.perf_counter()
        if self._echo_turn_open and isinstance(frame, VADUserStoppedSpeakingFrame):  # cycle 871
            self._echo_turn_open = False
            self.echo_turns_dropped += 1
            _bargein_log(f"echo_turn_dropped n={self.echo_turns_dropped}")
            frame.metadata["vs_echo_turn"] = True
            await self.push_frame(frame, direction)
            return
        if direction == FrameDirection.DOWNSTREAM and self.monitor.speaking:
            if self.dt_trace is not None and self._dt_quiet[0] > 0:  # cycle 849: near-end energy seen while not speaking
                q = self._dt_quiet
                _bargein_log(f"dt_quiet frames={q[0]:.0f} max_rms={q[1]:.0f} strong={q[2]:.0f} max_streak={q[3]:.0f}")
                self._dt_quiet = [0.0, 0.0, 0.0, 0.0, 0.0]
            if isinstance(frame, InputAudioRawFrame):  # cycle 866: res_db history independent of fast_dt
                _m866 = getattr(frame, "metadata", None)
                _rdb = _to_finite_float(_m866.get("vs_res_db")) if isinstance(_m866, Mapping) else None
                if _rdb is not None:
                    self._res_db_hist.append(_rdb)
            if isinstance(frame, VADUserStartedSpeakingFrame):
                peak = self.recent_dt_peak()
                if len(self.vad_dt_peaks) < 256:
                    self.vad_dt_peaks.append(peak)
                if self.vad_min_dt_rms > 0.0 and peak is not None and peak < self.vad_min_dt_rms:
                    # Opt-in (default off): VAD fired during bot speech with no near-end residual energy,
                    # which matches the 3G post-turn-3 echo-leak signature (c825/c833/c834). Do not cut the bot.
                    self.vad_suppressed += 1
                    _bargein_log(f"vad_suppressed dt_peak={peak:.0f} min={self.vad_min_dt_rms:.0f}")
                    if self._hold_echo_turn():
                        return
                    await self.push_frame(frame, direction)
                    return
                if self.vad_stale_dt_ms > 0.0 and peak is None and self._dt_hist:
                    _age_s = self.dt_hist_age_ms()
                    if _age_s is not None and _age_s >= self.vad_stale_dt_ms:
                        self.vad_stale_suppressed += 1
                        _bargein_log(f"vad_stale_suppressed dt_n={len(self._dt_hist)} dt_age_ms={_age_s:.0f} min_age={self.vad_stale_dt_ms:.0f}")
                        if self._hold_echo_turn():
                            return
                        await self.push_frame(frame, direction)
                        return
                _since_bot_ms = None if self._bot_start_t is None else (time.perf_counter() - self._bot_start_t) * 1000.0
                if (self.vad_empty_dt_restart_ms > 0.0 and peak is None and not self._dt_hist
                        and _since_bot_ms is not None and _since_bot_ms < self.vad_empty_dt_restart_ms):
                    self.vad_empty_dt_suppressed += 1
                    _bargein_log(f"vad_empty_dt_suppressed since_bot_ms={_since_bot_ms:.0f} max={self.vad_empty_dt_restart_ms:.0f}")
                    if self._hold_echo_turn():
                        return
                    await self.push_frame(frame, direction)
                    return
                self._dt_streak = 0
                self._dt_misses = 0
                self._dt_consec_hits = 0
                self._dt_onset_grace_used = False
                self.bargeins += 1
                inter = self._make_acoustic_interruption()
                self.monitor.mark_interrupted(inter.id)
                _age = self.dt_hist_age_ms()
                _bargein_log(f"emit trig=vad id={inter.id} dt_peak={'na' if peak is None else f'{peak:.0f}'} dt_n={len(self._dt_hist)} dt_age_ms={'na' if _age is None else f'{_age:.0f}'} since_bot_ms={'na' if _since_bot_ms is None else f'{_since_bot_ms:.0f}'} {self.res_db_summary()}")
                await self.push_frame(inter, direction)
            elif self.fast_dt_frames > 0 and isinstance(frame, InputAudioRawFrame):
                meta = getattr(frame, "metadata", None)
                raw_rms = meta.get("vs_dt_rms") if isinstance(meta, Mapping) else None
                val = _to_finite_float(raw_rms)
                dt_rms: float | None = val if (val is not None and val >= 0.0) else None
                if dt_rms is not None:
                    self._dt_hist.append((time.perf_counter(), dt_rms))
                if self.dt_trace is not None:  # cycle 847: per-speaking-span summary (opt-in VS_ACOUSTIC_DT_TRACE=1)
                    sp = self._dt_span
                    sp[0] += 1
                    if dt_rms is not None:
                        sp[1] = max(sp[1], dt_rms)
                        if dt_rms >= self.fast_dt_min_rms:
                            sp[2] += 1
                    if len(self._dt_span_vals) < _DT_SPAN_VALS_MAX:
                        self._dt_span_vals.append(-1 if dt_rms is None else int(round(dt_rms)))
                    if dt_rms is None:
                        _why = meta.get("vs_dt_why") if isinstance(meta, Mapping) else None
                        _wk = _why if isinstance(_why, str) else "nometa"
                        self._dt_span_why[_wk] = self._dt_span_why.get(_wk, 0) + 1
                    self._dt_span_whyseq.append(_dt_why_letter(dt_rms, meta, self.fast_dt_min_rms))
                    sp[3] = max(sp[3], self._dt_streak + (1 if (dt_rms is not None and dt_rms >= self.fast_dt_min_rms) else 0))
                tr = self.dt_trace
                if tr is not None and len(tr) < _DT_TRACE_MAX:
                    tr.append((time.perf_counter(), -1.0 if dt_rms is None else dt_rms, self._dt_streak))
                if dt_rms is not None and dt_rms >= self.fast_dt_min_rms:
                    self._dt_streak_peak = dt_rms if self._dt_streak == 0 else max(self._dt_streak_peak, dt_rms)
                    if self._dt_streak == 0:
                        self._dt_peak_held = False
                    self._dt_streak += 1
                    self._dt_consec_hits += 1
                    self._dt_misses = 0
                    if (
                        self._dt_streak >= self.fast_dt_frames
                        and self.fast_dt_peak_min > 0.0
                        and self._dt_streak_peak < self.fast_dt_peak_min
                    ):
                        if not self._dt_peak_held:
                            self._dt_peak_held = True
                            self.fast_dt_peak_suppressed += 1
                            _bargein_log(f"fast_dt_peak_held peak={self._dt_streak_peak:.0f} min={self.fast_dt_peak_min:.0f}")
                    elif (
                        self._dt_streak >= self.fast_dt_frames
                        and self.fast_dt_refractory_ms > 0.0
                        and self._last_dt_fast_t is not None
                        and (time.perf_counter() - self._last_dt_fast_t) * 1000.0 < self.fast_dt_refractory_ms
                    ):
                        self._dt_streak = 0
                        self._dt_consec_hits = 0
                        self.fast_dt_refractory_held += 1
                        _bargein_log(f"fast_dt_refractory_held since_ms={(time.perf_counter() - self._last_dt_fast_t) * 1000.0:.0f} max={self.fast_dt_refractory_ms:.0f}")
                    elif self._dt_streak >= self.fast_dt_frames:
                        self._dt_streak = 0
                        self._dt_consec_hits = 0
                        self._dt_onset_grace_used = False
                        self.bargeins += 1
                        self._last_dt_fast_t = time.perf_counter()
                        self.fast_dt_bargeins += 1
                        inter = self._make_acoustic_interruption()
                        inter.metadata["trigger"] = "dt_fast"
                        self.monitor.mark_interrupted(inter.id)
                        _bargein_log(f"emit trig=dt_fast id={inter.id}")
                        if self.dt_releases_echo_turn and self._echo_turn_open:
                            self._echo_turn_open = False
                            self.echo_turns_released += 1
                            _bargein_log(f"echo_turn_released_by_dt_fast n={self.echo_turns_released}")
                        _mark_vad_boost()
                        await self.push_frame(inter, direction)
                elif dt_rms is not None and dt_rms >= 0.5 * self.fast_dt_min_rms:
                    # Brief inter-syllable dip during confirmed double-talk: hold streak rather than hard-resetting
                    pass
                else:
                    # Single 20 ms 3G UL drop or frame-2 onset dip: hold once when preceded by >=2 consecutive
                    # strong frames OR once per onset at streak==1 (so 5 strong frames across a frame-2 dip fire
                    # on the first word without stalling, while alternating 1-frame spikes stay capped <=2 and
                    # 2 consecutive misses cancel grace so periodic 2-frame taps return to 0).
                    self._dt_misses += 1
                    if self._dt_misses == 1 and (
                        self._dt_consec_hits >= 2
                        or (self._dt_streak == 1 and not self._dt_onset_grace_used)
                    ):
                        if self._dt_consec_hits < 2:
                            self._dt_onset_grace_used = True
                        self._dt_consec_hits = 0
                    elif self._dt_misses == 2:
                        self._dt_streak = max(0, self._dt_streak - 2)
                        self._dt_consec_hits = 0
                    else:
                        self._dt_streak = max(0, self._dt_streak - 1)
                        self._dt_consec_hits = 0
                    if self._dt_streak == 0:
                        self._dt_onset_grace_used = False
        elif not self.monitor.speaking:
            if self.dt_trace is not None and self._dt_span[0] > 0:
                sp = self._dt_span
                _bargein_log(f"dt_span frames={sp[0]:.0f} max_rms={sp[1]:.0f} strong={sp[2]:.0f} max_streak={sp[3]:.0f} need={self.fast_dt_frames} min_rms={self.fast_dt_min_rms:.0f}")
                self._dt_span = [0.0, 0.0, 0.0, 0.0]
                _bargein_log("dt_span_vals " + ",".join(str(v) for v in self._dt_span_vals))
                self._dt_span_vals = []
                _bargein_log("dt_span_why " + (",".join(f"{k}={v}" for k, v in sorted(self._dt_span_why.items())) or "none"))
                self._dt_span_why = {}
                _bargein_log("dt_span_whytail " + ("".join(self._dt_span_whyseq[-_DT_WHYSEQ_TAIL:]) or "none"))
                self._dt_span_whyseq = []
            if self.dt_trace is not None and direction == FrameDirection.DOWNSTREAM and isinstance(frame, InputAudioRawFrame):
                _m = getattr(frame, "metadata", None)
                _v = _to_finite_float(_m.get("vs_dt_rms")) if isinstance(_m, Mapping) else None
                q = self._dt_quiet  # frames, max_rms, strong, max_streak, cur_streak
                q[0] += 1
                if _v is not None and _v >= 0.0:
                    q[1] = max(q[1], _v)
                    if _v >= self.fast_dt_min_rms:
                        q[2] += 1
                        q[4] += 1
                        q[3] = max(q[3], q[4])
                    else:
                        q[4] = 0
            self._dt_hist.clear()
            self._dt_streak = 0
            self._dt_misses = 0
            self._dt_consec_hits = 0
            self._dt_onset_grace_used = False
        await self.push_frame(frame, direction)


def build_ws_transport(
    host: str = "127.0.0.1",
    port: int = 8765,
    audio_in_sample_rate: int = 16000,
    audio_out_sample_rate: int = 16000,
    pipeline_sample_rate: int = 16000,
    add_wav_header: bool = False,
) -> SingleClientWebsocketServerTransport:
    if not isinstance(host, str) or not host.strip():
        raise ValueError(f"host must be a non-empty str, got {host!r}")
    host = host.strip()
    if isinstance(port, bool) or not isinstance(port, int) or not (0 <= port <= 65535):
        raise ValueError(f"port must be an int in 0..65535, got {port!r}")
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



# Verified hands-free full-duplex MDF EchoCancelIn defaults (Cycle 146-147):
# 0 false acoustic barge-ins + sub-1s Turn-2 V2V across 16 kHz / 8 kHz narrowband,
# -12 dB and louder -6 dB RT60=400 ms reverb, and simulated 4G jitter/packet-drop.
HANDS_FREE_ECHO_DEFAULTS: Mapping[str, str] = MappingProxyType({
    "VS_ECHO_GUARD": "mdf",
    "VS_ECHO_TAPS_MS": "480",
    "VS_ECHO_MAXLAG_MS": "360",
    "VS_ECHO_POSTFILTER": "1.0",
    "VS_ECHO_LEVEL_K": "4.0",
    "VS_ECHO_LEVEL_LAG_MS": "60",
    "VS_ECHO_LEVEL_COLD_ERLE_DB": "10.0",
    "VS_ECHO_LEVEL_COLD_FRAMES": "3",
    "VS_ECHO_LEVEL_MAX_RATIO": "0.75",
    "VS_ECHO_LEVEL_SOFT_KNEE": "1",
    "VS_ECHO_LEVEL_CUT_RELEASE": "1",
    "VS_ECHO_RES_RHO": "0.6",
    "VS_ECHO_RES_GAIN": "0.0",
    "VS_ECHO_FG_RESET_DT_GUARD": "1",
    "VS_ECHO_FG_RESET_RATIO": "1.5",
    "VS_ECHO_FG_RESET_FRAMES": "3",
    "VS_WHISPER_MAX_NO_SPEECH": "0.6",
    "VS_WHISPER_MIN_LOGPROB": "-1.0",
    "VS_WHISPER_LOGPROB_MIN_NO_SPEECH": "0.45",
    "VS_WHISPER_MAX_COMPRESSION_RATIO": "2.4",
    "VS_WHISPER_TEMPERATURE": "0",
    "VS_WHISPER_TRIM_LEAD": "1",
    "VS_ACOUSTIC_FAST_DT_FRAMES": "3",  # cycle 799: 4 -> 3, ~34 ms faster ack, no false barge-ins in probes
    "VS_ACOUSTIC_FAST_DT_MIN_RMS": "3500",
    "VS_VAD_STOP_SECS": "0.3",
    # cycle 860: c852-c857 barge-in combo promoted to hands-free defaults (2 consecutive fresh-seed 48/48 batches, c856/c857)
    "VS_VAD_BOOST_STOP_SECS": "0.4",
    "VS_VAD_BOOST_START_GRACE": "1",
    "VS_ACOUSTIC_VAD_MIN_DT_RMS": "4000",
    "VS_ACOUSTIC_VAD_STALE_DT_MS": "500",
    "VS_ACOUSTIC_FAST_DT_PEAK_MIN": "5400",
    # cycle 909: post-barge-in VAD window 1.5 s -> 2.5 s (c908 paired 48/48 vs c907 47/48 lost-t3; c909 fresh seeds 48/48)
    "VS_VAD_BOOST_MS": "2500",
    # cycle 922: spec-only STT tail (decode starts 120 ms into the 300 ms VAD stop wait; c921 fix).
    # c921b + c922 paired 4-lane batches: VAD-stop->first-audio p50 772/1083 vs 967/1305, p90 1523/1882 vs 1643/2068,
    # ok 48/48 vs 47/48, 0 splits, pooled t2 WER 0.064 vs 0.064, t3 0.189 vs 0.274.
    "VS_WHISPER_SPEC_MS": "120",
})


def apply_hands_free_echo_defaults(env: MutableMapping[str, str] | None = None) -> dict[str, str]:
    """Populate missing VS_ECHO_* keys with verified hands-free MDF defaults without overwriting overrides."""
    if env is not None and not isinstance(env, MutableMapping):
        raise TypeError(f"env must be a mutable mapping or None, got {type(env).__name__}")
    target = os.environ if env is None else env
    applied: dict[str, str] = {}
    for k, v in HANDS_FREE_ECHO_DEFAULTS.items():
        if k not in target:
            target[k] = v
            applied[k] = v
    return applied


async def reset_vad_processor(vad_proc: Any) -> None:
    """Reset Pipecat VADProcessor/VADController/SileroVADAnalyzer session state on disconnect.

    Runs the analyzer/ONNX model reset on the analyzer's single-worker executor so it
    serializes cleanly behind any in-flight analyze_audio() call, preventing stale SPEAKING
    state from suppressing vad.start on fast reconnect or firing phantom idle speech stops.
    """
    ctrl = getattr(vad_proc, "_vad_controller", None)
    if ctrl is None:
        return
    from pipecat.audio.vad.vad_analyzer import VADState

    ana = getattr(ctrl, "_vad_analyzer", None)

    def _reset_analyzer() -> None:
        if ana is None:
            return
        ana._vad_buffer = b""
        ana._vad_state = VADState.QUIET
        ana._vad_starting_count = 0
        ana._vad_stopping_count = 0
        ana._prev_volume = 0.0
        first_err: BaseException | None = None
        vt = getattr(ana, "_volume_tracker", None)
        if vt is not None and hasattr(vt, "reset"):
            try:
                vt.reset()
            except BaseException as exc:
                first_err = exc
        model = getattr(ana, "_model", None)
        if model is not None and hasattr(model, "reset_states"):
            try:
                model.reset_states()
            except BaseException as exc:
                if first_err is None:
                    first_err = exc
        if hasattr(ana, "_windows_since_reset"):
            ana._windows_since_reset = 0
        if hasattr(ana, "_low_confidence_windows"):
            ana._low_confidence_windows = 0
        if first_err is not None:
            raise first_err

    executor = getattr(ana, "_executor", None) if ana is not None else None
    try:
        if executor is not None:
            try:
                loop = asyncio.get_running_loop()
                await loop.run_in_executor(executor, _reset_analyzer)
            except RuntimeError:
                _reset_analyzer()
        else:
            _reset_analyzer()
    finally:
        ctrl._vad_state = VADState.QUIET
        ctrl._speech_activity_time = 0
        ctrl._last_audio_time = time.monotonic()


def build_ws_processors(
    transport: SingleClientWebsocketServerTransport,
    emit: Callable[[dict[str, Any]], None] | None = None,
    mode: str = "pipecat",
    use_real_local: bool = False,
    forward_speak_events: bool = True,
    acoustic_bargein: bool = True,
    hands_free: bool = False,
) -> List[FrameProcessor]:
    """Build ordered duplex WebSocket speak-path processors.

    When use_real_local=True, reuses server/whisper_loop/loop.py's real local processor
    factories (Silero VAD, faster-whisper, llama.cpp, Piper TTS, optional EchoCancelIn)
    bracketed by transport.input() and transport.output().
    """
    if not isinstance(mode, str) or mode not in PIPELINE_MODES:
        raise ValueError(f"unknown pipeline.mode {mode!r}")
    if emit is not None and not callable(emit):
        raise TypeError("emit must be callable or None")

    ser = getattr(getattr(transport, "_params", None), "serializer", None)
    get_epoch = (lambda _s=ser: _s._session_epoch) if isinstance(ser, RawPcmSpeakSerializer) else None
    fwd = SpeakStateForwarder(emit=emit, get_session_epoch=get_epoch) if forward_speak_events else None
    bridge_emit = fwd.record if fwd is not None else (emit or (lambda ev: None))

    def _attach_disconnect_handler(
        monitor_ref: BotSpeechMonitor | None = None,
        bargein_ref: AcousticBargeIn | None = None,
        ec_ref: Any = None,
        vad_ref: Any = None,
        stt_ref: Any = None,
        turn_gate_ref: Any = None,
        llm_ref: Any = None,
        tts_ref: Any = None,
        bridge_ref: SpeakStateBridge | None = None,
    ) -> None:
        async def _on_disconnect() -> None:
            inter = InterruptionFrame()
            inter.metadata["source"] = "disconnect"
            first_err: BaseException | None = None

            def _run_sync(fn: Callable[[], Any]) -> None:
                nonlocal first_err
                try:
                    fn()
                except BaseException as exc:
                    if first_err is None:
                        first_err = exc

            if monitor_ref is not None:
                _run_sync(lambda: monitor_ref.mark_interrupted(inter.id))
            if bargein_ref is not None:
                _run_sync(bargein_ref.reset)
            if ec_ref is not None:
                if hasattr(ec_ref, "reset"):
                    _run_sync(lambda: ec_ref.reset(clear_ref=True))
                else:
                    _run_sync(ec_ref.ref.cut)
            if vad_ref is not None:
                try:
                    await reset_vad_processor(vad_ref)
                except BaseException as exc:
                    if first_err is None:
                        first_err = exc
            if stt_ref is not None and hasattr(stt_ref, "reset"):
                _run_sync(stt_ref.reset)
            if turn_gate_ref is not None and hasattr(turn_gate_ref, "reset"):
                _run_sync(turn_gate_ref.reset)
            if llm_ref is not None and hasattr(llm_ref, "reset"):
                def _reset_llm() -> None:
                    try:
                        llm_ref.reset(cut_below_id=inter.id)
                    except TypeError:
                        llm_ref.reset()
                _run_sync(_reset_llm)
            if tts_ref is not None and hasattr(tts_ref, "reset"):
                def _reset_tts() -> None:
                    try:
                        tts_ref.reset(cut_below_id=inter.id)
                    except TypeError:
                        tts_ref.reset()
                _run_sync(_reset_tts)
            if bridge_ref is not None and hasattr(bridge_ref, "reset"):
                _run_sync(bridge_ref.reset)
            if fwd is not None:
                _run_sync(fwd.drop_pending)
            if isinstance(ser, RawPcmSpeakSerializer):
                _run_sync(ser.reset_session)
            try:
                await transport.input().push_frame(inter, FrameDirection.DOWNSTREAM)
            except BaseException as exc:
                if first_err is None:
                    first_err = exc
            if first_err is not None:
                raise first_err

        already_hooked = hasattr(transport, "_vs_disconnect_cb")
        transport._vs_disconnect_cb = _on_disconnect  # type: ignore[attr-defined]
        if not already_hooked:
            @transport.event_handler("on_client_disconnected")
            async def _vs_on_client_disconnected(_transport, _websocket):
                cb = getattr(_transport, "_vs_disconnect_cb", None)
                if cb is not None:
                    await cb()

    if use_real_local:
        applied_hands_free = apply_hands_free_echo_defaults() if hands_free else {}
        try:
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
            ec_proc = next((p for p in middle if type(p).__name__ == "EchoCancelIn"), None)
            monitor: BotSpeechMonitor | None = None
            bargein_proc: AcousticBargeIn | None = None
            if acoustic_bargein:
                vad_idx = next(
                    (i for i, p in enumerate(middle) if type(p).__name__ == "VADProcessor"),
                    None,
                )
                if vad_idx is not None:
                    monitor = BotSpeechMonitor()
                    bargein_proc = AcousticBargeIn(monitor, get_session_epoch=get_epoch)
                    middle.insert(vad_idx + 1, bargein_proc)
                    bridge_idx = next(
                        (i for i, p in enumerate(middle) if isinstance(p, SpeakStateBridge)),
                        len(middle) - 1,
                    )
                    # Place BotSpeechTap BEFORE SpeakStateBridge so stale TTS frames predating
                    # a barge-in or client disconnect are dropped before SpeakStateBridge can
                    # emit phantom tts.start/tts.chunk_played events or re-arm utterance_id.
                    middle.insert(bridge_idx, BotSpeechTap(monitor))
            if isinstance(ser, RawPcmSpeakSerializer) and ec_proc is not None:
                # Feed EchoCancelIn's PlaybackRef at the exact wire-paced transmission clock
                # of SingleClientWebsocketServerOutputTransport (avoids upstream queue lead).
                for p in middle:
                    if type(p).__name__ == "AudioFrameOut":
                        p._on_frame = lambda f, _ref=ec_proc.ref: (
                            _ref.cut() if isinstance(f, (InterruptionFrame, CancelFrame, EndFrame)) else None
                        )
                def _on_audio_out(raw: bytes, sr: int, _ref=ec_proc.ref, _mon=monitor) -> None:
                    try:
                        _ref.write(raw, sr)
                    finally:
                        if _mon is not None:
                            _mon.on_wire_audio_out(len(raw), sr)

                def _on_interruption(_ref=ec_proc.ref, _mon=monitor) -> None:
                    try:
                        _ref.cut()
                    finally:
                        if _mon is not None:
                            _mon.speaking = False

                ser.on_audio_out = _on_audio_out
                ser.on_interruption = _on_interruption

                def _on_wire_config(_sr: int, _ec=ec_proc, _bi=bargein_proc, _mon=monitor) -> None:
                    try:
                        if hasattr(_ec, "reset"):
                            _ec.reset(clear_ref=True)
                        else:
                            _ec.ref.cut()
                    finally:
                        if _mon is not None:
                            _mon.speaking = False
                        if _bi is not None and hasattr(_bi, "reset"):
                            _bi.reset()

                ser.on_wire_config = _on_wire_config
            elif isinstance(ser, RawPcmSpeakSerializer) and monitor is not None:
                ser.on_audio_out = lambda raw, sr, _mon=monitor: _mon.on_wire_audio_out(len(raw), sr)

                def _on_interruption_no_ec(_mon=monitor) -> None:
                    _mon.speaking = False

                ser.on_interruption = _on_interruption_no_ec

                def _on_wire_config_no_ec(_sr: int, _bi=bargein_proc, _mon=monitor) -> None:
                    _mon.speaking = False
                    if _bi is not None and hasattr(_bi, "reset"):
                        _bi.reset()

                ser.on_wire_config = _on_wire_config_no_ec
            vad_proc = next((p for p in middle if type(p).__name__ == "VADProcessor"), None)
            stt_proc = next((p for p in middle if type(p).__name__ == "FasterWhisperSTT"), None)
            turn_gate_proc = next((p for p in middle if type(p).__name__ == "TurnGate"), None)
            llm_proc = next((p for p in middle if type(p).__name__ == "LocalLLM"), None)
            tts_proc = next((p for p in middle if type(p).__name__ in ("PiperTTS", "StubTTS")), None)
            bridge_proc = next((p for p in middle if isinstance(p, SpeakStateBridge)), None)
            if isinstance(ser, RawPcmSpeakSerializer) and bridge_proc is not None:
                ser.get_mode = lambda _b=bridge_proc: _b.mode
            _attach_disconnect_handler(
                monitor_ref=monitor,
                bargein_ref=bargein_proc,
                ec_ref=ec_proc,
                vad_ref=vad_proc,
                stt_ref=stt_proc,
                turn_gate_ref=turn_gate_proc,
                llm_ref=llm_proc,
                tts_ref=tts_proc,
                bridge_ref=bridge_proc,
            )
        finally:
            for _k in applied_hands_free:
                os.environ.pop(_k, None)
        return [
            transport.input(),
            *middle,
            *([fwd] if fwd is not None else []),
            transport.output(),
        ]

    stub_llm = StubLLM()
    stub_tts = StubTTS()
    bridge_proc = SpeakStateBridge(emit=bridge_emit, mode=mode)
    if isinstance(ser, RawPcmSpeakSerializer):
        ser.get_mode = lambda _b=bridge_proc: _b.mode
    _attach_disconnect_handler(llm_ref=stub_llm, tts_ref=stub_tts, bridge_ref=bridge_proc)
    return [
        transport.input(),
        StubSTT(),
        stub_llm,
        stub_tts,
        bridge_proc,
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
    hands_free: bool = False,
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
        hands_free=hands_free,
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
    hands_free: bool = False,
) -> dict[str, Any]:
    """Construct transport + serializer + pipeline + worker with no network socket opened."""
    transport, pipeline, worker = build_ws_worker(
        host="127.0.0.1",
        port=0,
        mode=mode,
        audio_in_sample_rate=wire_sample_rate,
        audio_out_sample_rate=wire_sample_rate,
        use_real_local=use_real_local,
        hands_free=hands_free,
    )
    procs = [
        p
        for p in getattr(pipeline, "_processors", [])
        if type(p).__name__ not in ("PipelineSource", "PipelineSink")
    ]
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
        "hands_free": hands_free,
    }


def preload_ws_local_models(parallel: bool = True, warmup: bool = True) -> dict[str, Any]:
    """Preload (and optionally warm up) env-selected local STT/LLM/TTS models before
    accepting WebSocket clients so Turn 1 stays under the 1 s voice-to-voice target."""
    if str(_WHISPER_LOOP_DIR) not in sys.path:
        sys.path.insert(0, str(_WHISPER_LOOP_DIR))
    import loop as wl  # noqa: E402

    return wl.preload_models(parallel=parallel, warmup=warmup)


async def run_ws_server(
    host: str = "127.0.0.1",
    port: int = 8765,
    mode: str = "pipecat",
    wire_sample_rate: int = 16000,
    use_real_local: bool = False,
    hands_free: bool = False,
    handle_sigint: bool = True,
    handle_sigterm: bool = True,
    preload: bool = True,
    warmup: bool = True,
) -> None:
    if not isinstance(host, str) or not host.strip():
        raise ValueError(f"host must be a non-empty str, got {host!r}")
    if isinstance(port, bool) or not isinstance(port, int) or not (0 <= port <= 65535):
        raise ValueError(f"port must be an int in 0..65535, got {port!r}")
    if not isinstance(mode, str) or mode not in PIPELINE_MODES:
        raise ValueError(f"unknown pipeline.mode {mode!r}")
    if not _is_pos_int(wire_sample_rate):
        raise ValueError(f"wire_sample_rate must be a positive int, got {wire_sample_rate!r}")
    if use_real_local and preload:
        await asyncio.to_thread(preload_ws_local_models, parallel=True, warmup=warmup)
    _transport, _pipeline, worker = build_ws_worker(
        host=host,
        port=port,
        mode=mode,
        audio_in_sample_rate=wire_sample_rate,
        audio_out_sample_rate=wire_sample_rate,
        use_real_local=use_real_local,
        hands_free=hands_free,
    )
    runner = WorkerRunner(handle_sigint=handle_sigint, handle_sigterm=handle_sigterm)
    await runner.add_workers(worker)
    await runner.run()


def _normalize_json_mappings(obj: Any) -> Any:
    if isinstance(obj, Mapping):
        return {k: _normalize_json_mappings(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_normalize_json_mappings(v) for v in obj]
    if isinstance(obj, tuple):
        return [_normalize_json_mappings(v) for v in obj]
    return obj


def main(argv: Sequence[str] | None = None) -> int:
    if isinstance(argv, (str, bytes, bytearray, memoryview)):
        print("usage: ws_server.py [options] (argv must be a sequence of args, not str/bytes)", file=sys.stderr)
        return 2
    parser = argparse.ArgumentParser(description="Voice Stream Pipecat WebSocket audio server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--mode", choices=sorted(PIPELINE_MODES), default="pipecat")
    parser.add_argument("--wire-sample-rate", type=int, default=16000, help="Wire PCM16 rate (e.g. 8000 or 16000)")
    parser.add_argument("--real-local", action="store_true", help="Wire local VAD/STT/LLM/TTS")
    parser.add_argument("--hands-free", action="store_true", help="Apply verified MDF EchoCancelIn defaults for hands-free acoustic barge-in")
    parser.add_argument("--no-preload", action="store_true", help="Skip startup model preloading when --real-local is enabled")
    parser.add_argument("--no-warmup", action="store_true", help="Skip faster-whisper first-inference warmup during startup preloading")
    parser.add_argument("--dry-construct", action="store_true", help="Build only; no socket")
    args = parser.parse_args(list(argv) if argv is not None else None)
    if args.dry_construct:
        result = dry_construct(
            mode=args.mode,
            use_real_local=args.real_local,
            wire_sample_rate=args.wire_sample_rate,
            hands_free=args.hands_free,
        )
        print(json.dumps(result, indent=2, allow_nan=False))
        return 0 if isinstance(result, Mapping) and result.get("ok") is True else 1
    asyncio.run(
        run_ws_server(
            host=args.host,
            port=args.port,
            mode=args.mode,
            wire_sample_rate=args.wire_sample_rate,
            use_real_local=args.real_local,
            hands_free=args.hands_free,
            preload=not args.no_preload,
            warmup=not args.no_warmup,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
