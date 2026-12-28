"""Voice Stream whisper_loop low-latency alternative skeleton.

Shape: audio frames → StubWhisperSTT → StubLLM → StubTTS → Speak State tap → out.
No intermediate write-to-disk speak step. Barge-in via InterruptionFrame.
Reuses SpeakStateBridge from server/speak_state (shared flat dir; no install).
Announces mode=whisper_loop. Dry-construct verifies wiring without API keys.
"""

from __future__ import annotations

import argparse
from collections.abc import Mapping
import math
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any, List

# Shared bridge lives in server/speak_state/; import without packaging/install.
_SPEAK_STATE_DIR = Path(__file__).resolve().parent.parent / "speak_state"
for _d in (_SPEAK_STATE_DIR, Path(__file__).resolve().parent):  # bridge + loop_profile
    if str(_d) not in sys.path:
        sys.path.insert(0, str(_d))

from pipecat.frames.frames import (  # noqa: E402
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
from pipecat.pipeline.pipeline import Pipeline  # noqa: E402
from pipecat.pipeline.worker import PipelineParams, PipelineWorker  # noqa: E402
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor  # noqa: E402

from speak_state_bridge import PIPELINE_MODES, SpeakStateBridge  # noqa: E402
from loop_profile import setting  # noqa: E402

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


# Why a requested real component fell back to its stub (role -> reason). Filled by
# make_stt/make_tts/make_llm so a live run can't quietly drop to a stub unnoticed.
FALLBACKS: dict[str, str] = {}


def _parse_finite_float(
    raw: str | None,
    default: float | None = None,
    *,
    min_val: float | None = None,
    max_val: float | None = None,
    strict_min: bool = False,
) -> float | None:
    if raw is None or isinstance(raw, bool):
        return default
    s = str(raw).strip()
    if not s or not s.isascii():
        return default
    try:
        v = float(s)
    except (ValueError, OverflowError):
        return default
    if not math.isfinite(v):
        return default
    if min_val is not None and (v <= min_val if strict_min else v < min_val):
        return default
    if max_val is not None and v > max_val:
        return default
    return v


def _parse_finite_int(
    raw: str | None,
    default: int,
    *,
    min_val: int | None = None,
    max_val: int | None = None,
) -> int:
    if raw is None or isinstance(raw, bool):
        return default
    s = str(raw).strip()
    if not s or not s.isascii():
        return default
    try:
        v = int(s)
    except ValueError:
        return default
    if min_val is not None and v < min_val:
        return default
    if max_val is not None and v > max_val:
        return default
    return v


def _valid_cut_id(val: object) -> int | None:
    if isinstance(val, bool):
        return None
    if isinstance(val, int):
        return val if 0 <= val <= sys.maxsize else None
    if isinstance(val, float) and math.isfinite(val) and val >= 0:
        iv = int(val)
        return iv if 0 <= iv <= sys.maxsize else None
    return None


def _audio_byte_len(audio: object) -> int:
    if isinstance(audio, (bytes, bytearray)):
        return len(audio)
    if isinstance(audio, memoryview):
        try:
            return audio.nbytes
        except ValueError:
            return 0
    return 0


def _finite_float(val: object) -> float | None:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        return None
    try:
        v = float(val)
    except OverflowError:
        return None
    return v if math.isfinite(v) else None


def _finite_nonneg_float(val: object) -> float | None:
    v = _finite_float(val)
    if v is None or v < 0.0:
        return None
    return v


def _note_fallback(role: str, reason: str) -> None:
    import logging

    FALLBACKS[role] = reason
    logging.getLogger("voice_stream.whisper_loop").warning("%s fell back to stub: %s", role, reason)


def make_stt() -> FrameProcessor:
    """Real local faster-whisper STT when VS_WHISPER_STT=faster and the package imports,
    else the stub (keeps dry-construct dependency-free)."""
    import os

    if (os.environ.get("VS_WHISPER_STT") or "").strip().lower() == "faster":
        try:
            from whisper_stt import FasterWhisperSTT

            FALLBACKS.pop("stt", None)
            return FasterWhisperSTT()
        except Exception as exc:
            _note_fallback("stt", f"{type(exc).__name__}: {exc}")
            return StubWhisperSTT()
    FALLBACKS.pop("stt", None)
    return StubWhisperSTT()


def make_tts() -> FrameProcessor:
    """Real local Piper TTS when VS_WHISPER_TTS=piper, the package imports and the voice
    file exists, else the stub (keeps dry-construct dependency-free)."""
    import os

    if (os.environ.get("VS_WHISPER_TTS") or "").strip().lower() == "piper":
        try:
            from piper_tts import PiperTTS, voice_available

            if voice_available():
                FALLBACKS.pop("tts", None)
                return PiperTTS()
            _note_fallback("tts", "piper voice file not found")
        except Exception as exc:
            _note_fallback("tts", f"{type(exc).__name__}: {exc}")
        return StubTTS()
    FALLBACKS.pop("tts", None)
    return StubTTS()


def make_llm() -> FrameProcessor:
    """Real local llama.cpp LLM when VS_WHISPER_LLM=llama, the package imports and the GGUF
    exists, else the stub (keeps dry-construct dependency-free)."""
    import os

    if (os.environ.get("VS_WHISPER_LLM") or "").strip().lower() == "llama":
        try:
            import llama_cpp  # noqa: F401
            from local_llm import LocalLLM, model_available

            if model_available():
                FALLBACKS.pop("llm", None)
                return LocalLLM()
            _note_fallback("llm", "GGUF model file not found")
        except Exception as exc:
            _note_fallback("llm", f"{type(exc).__name__}: {exc}")
        return StubLLM()
    FALLBACKS.pop("llm", None)
    return StubLLM()


TURN_SRC_KEY = "vs_turn_src_id"
EARLY_START_WORDS = 3  # start replying on a stable-enough partial, before stt.final
_MAX_TEXT_CHARS = 32_768



def _is_stale_turn(
    frame: Frame,
    fid: int | None,
    cut_below_id: int,
    *,
    drop_untagged: bool = True,
) -> tuple[bool, int | None]:
    meta = getattr(frame, "metadata", None)
    src = _valid_cut_id(meta.get(TURN_SRC_KEY)) if isinstance(meta, Mapping) else None
    stale = (
        (src is not None and src < cut_below_id)
        or (src is None and fid is not None and fid < cut_below_id)
        or (drop_untagged and src is None and fid is None and cut_below_id > 0)
    )
    return stale, src


def _reply(src: Frame, *, src_id_override: int | None = None) -> TextFrame:
    """Reply tagged with the id of the transcript frame it answers (cancel-by-turn)."""
    raw_text = getattr(src, "text", "")
    txt = raw_text[:_MAX_TEXT_CHARS] if isinstance(raw_text, str) else ""
    reply = TextFrame(text=f"[whisper-llm] {txt}")
    src_id = src_id_override if src_id_override is not None else _valid_cut_id(getattr(src, "id", None))
    if src_id is not None:
        reply.metadata[TURN_SRC_KEY] = src_id
    return reply


class StubLLM(FrameProcessor):
    """Placeholder LLM — low-latency stub; swap for real model later.

    Transcription frames always pass through (Speak State needs stt.partial/stt.final).
    Early start: the reply begins once per turn on the first partial with
    >= EARLY_START_WORDS words, or on the final if no partial qualified.
    """

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self.early_src_id: int | None = None  # transcript id the early reply answered
        self.cut_below_id = 0
        self.dropped_turns = 0

    def reset(self, cut_below_id: int = 0) -> None:
        """Synchronously clear early-start state and advance turn watermark."""
        self.early_src_id = None
        cid = _valid_cut_id(cut_below_id)
        if cid is not None and cid > self.cut_below_id:
            self.cut_below_id = cid

    def _early_reply_live(self) -> bool:
        # An early reply counts only if it answered a transcript newer than the last
        # interruption (InterruptionFrame can overtake queued partials; ids increase globally).
        return self.early_src_id is not None and self.early_src_id >= self.cut_below_id

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        fid = _valid_cut_id(getattr(frame, "id", None))
        if isinstance(frame, (CancelFrame, EndFrame)):
            self.reset(fid or 0)
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, InterruptionFrame):
            if fid is not None and fid > self.cut_below_id:
                self.cut_below_id = fid
            if self.early_src_id is not None and self.early_src_id < self.cut_below_id:
                self.early_src_id = None
            await self.push_frame(frame, direction)
            return
        if (
            isinstance(frame, (VADUserStartedSpeakingFrame, UserStartedSpeakingFrame))
            and direction == FrameDirection.DOWNSTREAM
        ):
            if fid is not None and fid > self.cut_below_id:
                self.cut_below_id = fid
            if self.early_src_id is not None and self.early_src_id < self.cut_below_id:
                self.early_src_id = None
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, InterimTranscriptionFrame):
            await self.push_frame(frame, direction)
            if direction != FrameDirection.DOWNSTREAM:
                return
            stale, src = _is_stale_turn(frame, fid, self.cut_below_id, drop_untagged=False)
            raw_text = getattr(frame, "text", None)
            if (not self._early_reply_live()
                    and not stale
                    and isinstance(raw_text, str)
                    and len(raw_text[:_MAX_TEXT_CHARS].split(None, EARLY_START_WORDS)) >= EARLY_START_WORDS):
                eff_src = src if src is not None else fid
                if eff_src is not None:
                    self.early_src_id = eff_src
                await self.push_frame(_reply(frame, src_id_override=eff_src), direction)
            return
        if isinstance(frame, TranscriptionFrame):
            await self.push_frame(frame, direction)
            if direction != FrameDirection.DOWNSTREAM:
                return
            stale, src = _is_stale_turn(frame, fid, self.cut_below_id, drop_untagged=False)
            if stale:
                self.dropped_turns += 1
                self.early_src_id = None
                return
            if not self._early_reply_live():
                await self.push_frame(_reply(frame, src_id_override=src), direction)
            self.early_src_id = None  # turn ends at final
            return
        if isinstance(frame, TextFrame) and direction == FrameDirection.DOWNSTREAM:
            stale, src = _is_stale_turn(frame, fid, self.cut_below_id)
            if stale:
                self.dropped_turns += 1
                return
            reply = _reply(frame, src_id_override=src)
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
        cid = _valid_cut_id(cut_below_id)
        if cid is not None and cid > self.cut_below_id:
            self.cut_below_id = cid

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        fid = _valid_cut_id(getattr(frame, "id", None))
        if isinstance(frame, CancelFrame):
            self.reset(fid or 0)
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, EndFrame):
            if fid is not None and fid > self.cut_below_id:
                self.cut_below_id = fid
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, InterruptionFrame):
            self.speaking = False
            # Cancel by turn (same rule as server/pipecat): drop replies answering a
            # transcript created before this interruption; frame ids increase globally.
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
            isinstance(frame, TextFrame)
            and direction == FrameDirection.DOWNSTREAM
            and not isinstance(frame, (InterimTranscriptionFrame, TranscriptionFrame))
        ):
            stale, _ = _is_stale_turn(frame, fid, self.cut_below_id)
            if stale:
                self.dropped_replies += 1
                return
            self.speaking = True
        await self.push_frame(frame, direction)


class AudioFrameOut(FrameProcessor):
    """Placeholder transport output — speech frames leave here (no disk write).
    on_frame, if given, sees every downstream frame (in-memory sink for run_file)."""

    def __init__(self, on_frame=None, **kwargs):
        super().__init__(**kwargs)
        if on_frame is not None and not callable(on_frame):
            raise TypeError("on_frame must be callable or None")
        self._on_frame = on_frame
        self.on_frame_errors = 0

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        cb = self._on_frame
        if callable(cb) and direction == FrameDirection.DOWNSTREAM:
            try:
                cb(frame)
            except Exception:
                self.on_frame_errors += 1
        await self.push_frame(frame, direction)


def make_vad() -> FrameProcessor | None:
    """Opt-in real VAD (VS_VAD=silero): pipecat VADProcessor + SileroVADAnalyzer ahead of STT,
    emitting VADUserStarted/StoppedSpeakingFrame from the audio itself. VS_VAD_STOP_SECS sets
    stop_secs (default 0.2, pipecat's VAD_STOP_SECS). Silero runs at 8/16 kHz: the analyzer
    takes the pipeline audio_in_sample_rate (16000 by default), so feed 16 kHz audio."""
    if setting("VS_VAD").strip().lower() != "silero":
        FALLBACKS.pop("vad", None)
        return None
    try:
        from pipecat.audio.vad.silero import SileroVADAnalyzer
        from pipecat.audio.vad.vad_analyzer import VADParams
        from pipecat.processors.audio.vad_processor import VADProcessor
    except Exception as e:  # noqa: BLE001
        _note_fallback("vad", f"silero unavailable: {e!r}")
        return None
    stop = _parse_finite_float(setting("VS_VAD_STOP_SECS", "0.2"), 0.2, min_val=0.0, strict_min=True)
    kw: dict[str, float] = {"stop_secs": stop if stop is not None else 0.2}
    start_s = _parse_finite_float(setting("VS_VAD_START_SECS"), None, min_val=0.0)
    if start_s is not None:  # opt-in: speech needed before VADUserStarted (pipecat default 0.2)
        kw["start_secs"] = start_s
    conf = _parse_finite_float(setting("VS_VAD_CONFIDENCE"), None, min_val=0.0, max_val=1.0)
    if conf is not None:  # opt-in: Silero speech confidence threshold (pipecat default 0.7)
        kw["confidence"] = conf
    min_vol = _parse_finite_float(setting("VS_VAD_MIN_VOLUME"), None, min_val=0.0, max_val=1.0)
    if min_vol is not None:  # opt-in: smoothed volume floor (pipecat default 0.6; 0.4 avoids 160ms ramp lag after AEC mute)
        kw["min_volume"] = min_vol
    try:
        _cls = SileroVADAnalyzer
        if setting("VS_VAD_TRACE").strip() == "1":  # cycle 840: opt-in conf/vol trace on VAD stops
            from vad_trace import traced
            _cls = traced(SileroVADAnalyzer)
        # cycle 842 window, default-on since cycle 846 (two order-swapped pairs c844/c845): lower threshold
        # only right after an acoustic barge-in. VS_VAD_BOOST_OFF=1 opts out; VS_VAD_BOOST_CONF overrides 0.55.
        boost_c = None
        if setting("VS_VAD_BOOST_OFF").strip() != "1":
            boost_c = _parse_finite_float(setting("VS_VAD_BOOST_CONF", "0.55"), 0.55, min_val=0.0, max_val=1.0)
        if boost_c is not None:
            from vad_boost import boosted
            boost_ms = _parse_finite_float(setting("VS_VAD_BOOST_MS", "1500"), 1500.0, min_val=0.0)
            boost_stop = _parse_finite_float(setting("VS_VAD_BOOST_STOP_SECS"), None, min_val=0.0, strict_min=True)  # cycle 852 opt-in
            _cls = boosted(_cls, boost_c, (boost_ms if boost_ms is not None else 1500.0) / 1000.0, boost_stop,
                           start_grace=setting("VS_VAD_BOOST_START_GRACE").strip() == "1",  # cycle 853 opt-in
                           start_frames=int(_parse_finite_float(setting("VS_VAD_BOOST_START_FRAMES"), 0.0, min_val=0.0) or 0) or None,  # cycle 878 opt-in
                           smooth_start=_parse_finite_float(setting("VS_VAD_BOOST_SMOOTH_START"), None, min_val=0.0, max_val=1.0))  # cycle 878 opt-in
        proc = VADProcessor(vad_analyzer=_cls(params=VADParams(**kw)))
        FALLBACKS.pop("vad", None)
        return proc
    except Exception as e:  # noqa: BLE001
        _note_fallback("vad", f"silero init failed: {e!r}")
        return None


def build_processors(emit=None, mode: str = MODE, on_out=None) -> List[FrameProcessor]:
    """Ordered chain: audio in → Whisper STT → LLM → TTS → Speak State → out."""
    if mode != MODE:
        raise ValueError(f"whisper_loop build_processors expects mode={MODE!r}, got {mode!r}")
    if emit is not None and not callable(emit):
        raise TypeError("emit must be callable or None")
    if on_out is not None and not callable(on_out):
        raise TypeError("on_out must be callable or None")
    emit = emit or (lambda ev: None)
    vad = make_vad()
    grace_ms = _parse_finite_float(setting("VS_TURN_GRACE_MS"), None, min_val=0.0)
    gate = None
    if grace_ms is not None and vad is not None:  # needs real VAD start frames to know speech resumed
        from turn_gate import TurnGate
        revoke_ms = _parse_finite_float(setting("VS_TURN_REVOKE_MS"), None, min_val=0.0)
        gate = TurnGate(grace_ms=grace_ms, mode=setting("VS_TURN_MODE", "hold"), revoke_ms=revoke_ms)
    ec = None
    _eg_mode = setting("VS_ECHO_GUARD").strip().lower()
    if _eg_mode in ("nlms", "mdf") and vad is not None:  # opt-in echo cancel ahead of the VAD
        from echo_cancel import EchoCancelIn, PlaybackRef, playback_tap
        import os

        _env = os.environ.get
        _default_taps = 480.0 if _eg_mode == "mdf" else 400.0
        ec = EchoCancelIn(
            PlaybackRef(),
            taps_ms=_parse_finite_float(_env("VS_ECHO_TAPS_MS"), _default_taps, min_val=1.0),
            dual=_env("VS_ECHO_DUAL", "1").strip() != "0",
            res_k=_parse_finite_float(_env("VS_ECHO_RES_K"), None, min_val=0.0),
            res_rho=_parse_finite_float(_env("VS_ECHO_RES_RHO"), None, min_val=0.0, max_val=1.0),
            res_gain=_parse_finite_float(_env("VS_ECHO_RES_GAIN"), 0.1, min_val=0.0, max_val=1.0),
            maxlag_ms=_parse_finite_float(_env("VS_ECHO_MAXLAG_MS"), 200.0, min_val=1.0),
            level_k=_parse_finite_float(_env("VS_ECHO_LEVEL_K"), None, min_val=0.0),
            level_tau_ms=_parse_finite_float(_env("VS_ECHO_LEVEL_TAU_MS"), 60.0, min_val=1.0),
            level_lag_ms=_parse_finite_float(_env("VS_ECHO_LEVEL_LAG_MS"), 60.0, min_val=0.0),
            level_cold_erle_db=_parse_finite_float(_env("VS_ECHO_LEVEL_COLD_ERLE_DB"), None),
            level_cold_frames=_parse_finite_int(_env("VS_ECHO_LEVEL_COLD_FRAMES"), 3, min_val=1),
            level_cold_total_db=_parse_finite_float(_env("VS_ECHO_LEVEL_COLD_TOTAL_DB"), None),
            res_gain_erl_ref=_parse_finite_float(_env("VS_ECHO_RES_GAIN_ERL_REF"), None, min_val=1e-6),
            level_erl_cap=_parse_finite_float(_env("VS_ECHO_LEVEL_ERL_CAP"), 0.25, min_val=1e-4),
            level_erl_peak_ratio=_parse_finite_float(_env("VS_ECHO_LEVEL_ERL_PEAK_RATIO"), 0.5, min_val=1e-4),
            level_max_ratio=_parse_finite_float(_env("VS_ECHO_LEVEL_MAX_RATIO"), None, min_val=0.0),
            level_soft_knee=_env("VS_ECHO_LEVEL_SOFT_KNEE", "0").strip() == "1",
            level_soft_knee_floor=_parse_finite_float(_env("VS_ECHO_LEVEL_SOFT_KNEE_FLOOR"), 2.0, min_val=0.0),
            level_soft_knee_release=_parse_finite_float(_env("VS_ECHO_LEVEL_SOFT_KNEE_RELEASE"), 0.0, min_val=0.0, max_val=0.99),
            level_soft_knee_erl_ref=_parse_finite_float(_env("VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF"), None, min_val=1e-6),
            level_soft_knee_max_ratio=_parse_finite_float(_env("VS_ECHO_LEVEL_SOFT_KNEE_MAX_RATIO"), None, min_val=0.05, max_val=0.99),
            level_cut_release=_env("VS_ECHO_LEVEL_CUT_RELEASE", "0").strip() == "1",
            fg_reset_dt_guard=_env("VS_ECHO_FG_RESET_DT_GUARD", "0").strip() == "1",
            fg_reset_ratio=_parse_finite_float(_env("VS_ECHO_FG_RESET_RATIO"), 1.1, min_val=0.0, strict_min=True),
            fg_reset_frames=_parse_finite_int(_env("VS_ECHO_FG_RESET_FRAMES"), 1, min_val=1),
            copy_ratio=_parse_finite_float(_env("VS_ECHO_COPY_RATIO"), 0.85, min_val=0.0, strict_min=True),
            copy_erle=_parse_finite_float(_env("VS_ECHO_COPY_ERLE"), 0.5, min_val=0.0),
            copy_dt_guard=_env("VS_ECHO_COPY_DT_GUARD", "0").strip() == "1",
            copy_dt_k=_parse_finite_float(_env("VS_ECHO_COPY_DT_K"), None, min_val=0.0),
            backend=_eg_mode,
            mu=_parse_finite_float(_env("VS_ECHO_MU"), None, min_val=0.0, strict_min=True),
            psd_beta=_parse_finite_float(_env("VS_ECHO_PSD_BETA"), None, min_val=0.0, max_val=1.0),
            floor_rms=_parse_finite_float(_env("VS_ECHO_FLOOR_RMS"), None, min_val=0.0),
            postfilter=_parse_finite_float(_env("VS_ECHO_POSTFILTER"), 0.0, min_val=0.0),
            postfilter_dt_scale=_parse_finite_float(_env("VS_ECHO_POSTFILTER_DT_SCALE"), None, min_val=0.0),
            dt_bypass_ratio=_parse_finite_float(_env("VS_ECHO_DT_BYPASS_RATIO"), None, min_val=0.0, max_val=1.0),
            dt_bypass_min_erl=_parse_finite_float(_env("VS_ECHO_DT_BYPASS_MIN_ERL"), None, min_val=0.0),
            postfilter_erl_ref=_parse_finite_float(_env("VS_ECHO_POSTFILTER_ERL_REF"), None, min_val=1e-6),
            postfilter_erl_max_scale=_parse_finite_float(_env("VS_ECHO_POSTFILTER_ERL_MAX_SCALE"), 1.5, min_val=1.0),
        )
        on_out = playback_tap(ec.ref, on_out)
    return [
        AudioFrameIn(),
        *([ec] if ec is not None else []),
        *([vad] if vad is not None else []),
        make_stt(),
        *([gate] if gate is not None else []),
        make_llm(),
        make_tts(),
        SpeakStateBridge(emit=emit, mode=mode),
        AudioFrameOut(on_frame=on_out),
    ]


def build_pipeline(emit=None) -> Pipeline:
    return Pipeline(build_processors(emit=emit))


def build_worker(pipeline: Pipeline | None = None) -> PipelineWorker:
    if pipeline is not None and not isinstance(pipeline, Pipeline):
        raise TypeError(f"pipeline must be a Pipeline or None, got {type(pipeline).__name__}")
    pipeline = pipeline or build_pipeline()
    params = PipelineParams(
        enable_metrics=True,
        enable_usage_metrics=False,
    )
    return PipelineWorker(pipeline, params=params, enable_rtvi=False)


def preload_models(parallel: bool = True, warmup: bool = False) -> dict[str, Any]:
    """Load the real models the env asks for (VS_WHISPER_STT=faster, VS_WHISPER_TTS=piper,
    VS_WHISPER_LLM=llama) at session start, so the first turn doesn't pay the load.
    When warmup=True, also runs faster-whisper's short silent first-inference warmup in the
    STT preload thread so cold-start CPU kernels don't stall Turn 1.
    Each loader caches, so make_stt/make_tts/make_llm reuse them. Returns per-model and
    wall-clock ms; a model that fails to load is recorded in FALLBACKS, never raised."""
    import os
    import time
    from concurrent.futures import ThreadPoolExecutor

    jobs = {}
    if (os.environ.get("VS_WHISPER_STT") or "").strip().lower() == "faster":
        def _stt():
            from whisper_stt import load_model, warmup_model
            model_name = setting("VS_WHISPER_MODEL").strip() or "tiny.en"
            load_model(model_name)
            if warmup:
                return _finite_nonneg_float(warmup_model(model_name))
            return None
        jobs["stt"] = _stt
    if (os.environ.get("VS_WHISPER_TTS") or "").strip().lower() == "piper":
        def _tts():
            from piper_tts import load_voice
            load_voice()
            return None
        jobs["tts"] = _tts
    if (os.environ.get("VS_WHISPER_LLM") or "").strip().lower() == "llama":
        def _llm():
            from local_llm import load_llm
            load_llm()
            return None
        jobs["llm"] = _llm

    def timed(item):
        name, fn = item
        t0 = time.perf_counter()
        try:
            w_ms = fn()
            return name, round(max(0.0, time.perf_counter() - t0) * 1000.0, 1), w_ms, None
        except Exception as exc:
            return name, None, None, f"{type(exc).__name__}: {exc}"

    t0 = time.perf_counter()
    if parallel and len(jobs) > 1:
        with ThreadPoolExecutor(max_workers=len(jobs)) as ex:
            results = list(ex.map(timed, jobs.items()))
    else:
        results = [timed(i) for i in jobs.items()]
    out: dict[str, Any] = {
        "parallel": parallel,
        "warmup": warmup,
        "load_ms": {},
        "warmup_ms": {},
        "errors": {},
    }
    for name, ms, w_ms, err in results:
        if err:
            out["errors"][name] = err
            _note_fallback(name, f"preload failed: {err}")
        else:
            FALLBACKS.pop(name, None)
            out["load_ms"][name] = ms
            if w_ms is not None:
                out["warmup_ms"][name] = w_ms
    out["wall_ms"] = round(max(0.0, time.perf_counter() - t0) * 1000.0, 1)
    return out


def _convolve_valid_fft(h, ir, ir_fft=None, nfft: int = 0):
    """Exact equivalent of np.convolve(h, ir, mode='valid') using rfft with zero-input fast path."""
    import numpy as np
    if len(ir) == 0:
        return np.zeros(0, dtype=np.float64)
    out_len = len(h) - len(ir) + 1
    if out_len <= 0 or not np.any(h):
        return np.zeros(max(0, out_len), dtype=np.float64)
    need = len(h) + len(ir) - 1
    if ir_fft is None or nfft < need:
        nfft = 1 << (need - 1).bit_length()
        ir_fft = np.fft.rfft(ir, n=nfft)
    y = np.fft.irfft(np.fft.rfft(h, n=nfft) * ir_fft, n=nfft)
    return y[len(ir) - 1 : len(ir) - 1 + out_len]



class _BurstPlayTracker:
    """Track audio actually played in the current TTS reply burst for barge-in/revoke metrics.

    Accumulates burst audio duration and subtracts queued unplayed audio at interrupt time,
    instead of resetting a burst start timestamp on any >1 us pacing jitter (cycle 134).
    """

    def __init__(self, idle_reset_s: float = 0.1):
        idle = _finite_nonneg_float(idle_reset_s)
        self.idle_reset_s = idle if idle is not None else 0.1
        self.play_clock = 0.0
        self.burst_audio_s = 0.0
        self.in_burst = False

    def start(self) -> None:
        self.burst_audio_s = 0.0
        self.in_burst = True

    def stop(self) -> None:
        self.in_burst = False

    def add(self, now: float, dur: float) -> None:
        now_f = _finite_float(now)
        dur_f = _finite_float(dur)
        if now_f is None or dur_f is None or dur_f <= 0.0:
            return
        if not self.in_burst and self.play_clock > 0.0 and now_f > self.play_clock + self.idle_reset_s:
            self.burst_audio_s = 0.0
        pstart = max(self.play_clock, now_f)
        self.play_clock = pstart + dur_f
        self.burst_audio_s += dur_f

    def interrupt(self, t_int: float) -> tuple[float | None, float | None]:
        t_f = _finite_float(t_int)
        if t_f is None or self.burst_audio_s <= 0.0:
            self.in_burst = False
            return None, None
        queued = max(0.0, self.play_clock - t_f)
        heard = max(0.0, self.burst_audio_s - queued)
        self.play_clock = min(self.play_clock, t_f)
        self.in_burst = False
        return heard, queued


async def run_file(pcm_path: str, sample_rate: int = 24000, paced: bool = True,
                   tail_s: float = 4.0, bargein_after_s: float | None = None,
                   vad_trail_s: float = 1.5) -> dict[str, Any]:
    """Minimal local live run: preload_models(), build the same pipeline as live
    (build_processors), run it in a PipelineWorker under a WorkerRunner, feed a
    16-bit mono PCM file as 20 ms InputAudioRawFrames (paced at real time by default),
    then VADUserStoppedSpeakingFrame. Speech out is counted in memory at AudioFrameOut,
    never written to disk. Base for a mic transport.
    bargein_after_s: publish a Speak State bargein through SpeakStateBusFeeder that long
    after the first audio out, and measure bargein -> TTS stop and audio frames that still
    reach AudioFrameOut after it. TTS is paced at playback rate here (no real output
    transport yet), so speech is still going out when the bargein lands."""
    import asyncio
    import os
    import time

    from pipecat.frames.frames import EndFrame, InputAudioRawFrame, TTSAudioRawFrame, TTSStartedFrame, TTSStoppedFrame, VADUserStoppedSpeakingFrame
    from pipecat.workers.runner import WorkerRunner

    if not isinstance(pcm_path, (str, os.PathLike)) or not os.fspath(pcm_path) or (isinstance(pcm_path, str) and not pcm_path.strip()):
        raise ValueError(f"pcm_path must be a non-empty path, got {pcm_path!r}")
    if isinstance(sample_rate, bool) or not isinstance(sample_rate, int) or sample_rate < 100 or sample_rate > 1_000_000:
        raise ValueError(f"sample_rate must be an int in [100, 1000000], got {sample_rate!r}")
    tail_f = _finite_nonneg_float(tail_s)
    if tail_f is None:
        raise ValueError(f"tail_s must be a finite non-negative number, got {tail_s!r}")
    tail_s = tail_f
    vad_trail_f = _finite_nonneg_float(vad_trail_s)
    if vad_trail_f is None:
        raise ValueError(f"vad_trail_s must be a finite non-negative number, got {vad_trail_s!r}")
    vad_trail_s = vad_trail_f
    if bargein_after_s is not None:
        bargein_f = _finite_nonneg_float(bargein_after_s)
        if bargein_f is None:
            raise ValueError(f"bargein_after_s must be None or a finite non-negative number, got {bargein_after_s!r}")
        bargein_after_s = bargein_f

    if isinstance(pcm_path, (bytes, bytearray, memoryview)):
        raise ValueError("pcm_path must be a str or os.PathLike[str], not bytes")
    raw_pcm_path = os.fspath(pcm_path)
    if not isinstance(raw_pcm_path, str) or not raw_pcm_path.strip():
        raise ValueError(f"pcm_path must be a non-empty string path, got {pcm_path!r}")
    if len(raw_pcm_path) > 4096:
        raise ValueError(f"pcm_path exceeds 4096 characters (len={len(raw_pcm_path)})")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in raw_pcm_path):
        raise ValueError(f"pcm_path contains ASCII control characters: {raw_pcm_path!r}")
    pcm_file = Path(raw_pcm_path)
    if not pcm_file.exists():
        raise FileNotFoundError(f"pcm_path does not exist: {pcm_path!r}")
    if not pcm_file.is_file():
        raise IsADirectoryError(f"pcm_path is not a regular file: {pcm_path!r}")

    preload = preload_models()
    seen: dict[str, Any] = {"first_audio_t": None, "audio_bytes": 0, "texts": []}
    burst = _BurstPlayTracker()
    first_audio_ev = asyncio.Event()  # set by on_out; event waits, no polling on the loop
    fed_done_ev = asyncio.Event()

    # opt-in simulated speaker echo (VS_SIM_ECHO_DB, VS_SIM_ECHO_DELAY_MS): modeled playback is mixed
    # back into the fed mic audio at that gain and delay. SIMULATED echo, not a real room or speaker.
    sim_ref = None
    sim_db = _parse_finite_float(setting("VS_SIM_ECHO_DB"), None, min_val=-200.0, max_val=120.0)
    if sim_db is not None:
        from echo_cancel import PlaybackRef
        sim_ref = PlaybackRef()
        sim_gain = 10 ** (sim_db / 20.0)
        _delay_ms = _parse_finite_float(setting("VS_SIM_ECHO_DELAY_MS", "60"), 60.0, min_val=0.0, max_val=30000.0)
        sim_delay = (_delay_ms if _delay_ms is not None else 60.0) / 1000.0
        # optional room reverb (VS_SIM_ECHO_RT60_MS): direct path + exponentially decaying noise tail,
        # fixed seed, energy-normalised so VS_SIM_ECHO_DB stays the total echo level (cycle 077)
        _rt60_ms = _parse_finite_float(setting("VS_SIM_ECHO_RT60_MS", "0"), 0.0, min_val=0.0, max_val=30000.0)
        sim_rt60 = (_rt60_ms if _rt60_ms is not None else 0.0) / 1000.0
        sim_ir = None
        sim_ir_fft = None
        sim_nfft = 0
        _n = int(16000 * sim_rt60)
        if sim_rt60 > 0 and _n >= 2:
            import numpy as _np
            _t = _np.arange(_n) / 16000.0
            _tail = _np.random.default_rng(77).normal(0, 1, _n) * 10 ** (-3 * _t / sim_rt60)
            _tail[0] = 0.0
            _tail_norm = float(_np.sqrt((_tail ** 2).sum()))
            if _tail_norm > 0:
                _tail *= 0.7 / _tail_norm  # tail holds about half the energy
            sim_ir = _tail; sim_ir[0] = 0.7
            sim_ir /= _np.sqrt((sim_ir ** 2).sum())
            sim_nfft = 1 << (320 + 2 * len(sim_ir) - 3).bit_length()
            sim_ir_fft = _np.fft.rfft(sim_ir, n=sim_nfft)

    sim_own = sim_ref is not None
    def on_out(frame):
        audio_bytes = _audio_byte_len(frame.audio) if isinstance(frame, TTSAudioRawFrame) else 0
        if sim_ref is not None and sim_own:
            if isinstance(frame, TTSAudioRawFrame):
                _sr = getattr(frame, "sample_rate", None)
                if audio_bytes > 0 and isinstance(_sr, int) and not isinstance(_sr, bool) and _sr > 0:
                    sim_ref.write(frame.audio, _sr)
            elif isinstance(frame, CancelFrame):
                sim_ref.reset()
            elif isinstance(frame, InterruptionFrame):
                sim_ref.cut()
        if isinstance(frame, CancelFrame):
            burst.stop()
        elif isinstance(frame, TTSStartedFrame):
            burst.start()
        elif isinstance(frame, TTSStoppedFrame):
            burst.stop()
        elif isinstance(frame, TTSAudioRawFrame):
            if audio_bytes == 0:
                return
            now = time.perf_counter()
            if now - seen.get("prev_audio_t", -1e9) > 0.2:
                seen.setdefault("audio_starts", []).append(now)
            seen["prev_audio_t"] = now
            if seen["first_audio_t"] is None:
                seen["first_audio_t"] = now
                first_audio_ev.set()
            if seen.get("bargein_t") is not None:
                seen["frames_after_bargein"] = seen.get("frames_after_bargein", 0) + 1
            seen["audio_bytes"] += audio_bytes
            sr = getattr(frame, "sample_rate", None)
            ch = getattr(frame, "num_channels", None)
            if (
                audio_bytes > 0
                and isinstance(sr, int) and not isinstance(sr, bool) and sr > 0
                and isinstance(ch, int) and not isinstance(ch, bool) and ch > 0
            ):
                dur = audio_bytes / (2 * sr * ch)
                seen["audio_s"] = seen.get("audio_s", 0.0) + dur
                burst.add(now, dur)
        elif isinstance(frame, TranscriptionFrame):
            seen["texts"].append(frame.text)
        elif isinstance(frame, InterruptionFrame):
            t_int = time.perf_counter()
            heard, queued = burst.interrupt(t_int)
            if "audio_ms_at_first_interrupt" not in seen:
                # reply audio already out when the first interruption (e.g. a turn-gate revoke) lands
                seen["audio_ms_at_first_interrupt"] = round(seen.get("audio_s", 0.0) * 1000.0, 1)
                if heard is not None and queued is not None:
                    seen["heard_ms_before_first_interrupt"] = round(heard * 1000.0, 1)
                    seen["queued_unplayed_ms_at_first_interrupt"] = round(queued * 1000.0, 1)
        elif isinstance(frame, VADUserStoppedSpeakingFrame):
            seen["vad_stops"] = seen.get("vad_stops", 0) + 1
            seen["last_vad_stop_t"] = time.perf_counter()
            if seen.get("last_loud_t") is not None:
                seen["last_speech_to_vad_stop_ms"] = round(max(0.0, time.perf_counter() - seen["last_loud_t"]) * 1000.0, 1)

    processors = build_processors(on_out=on_out)
    off = 1 if any(type(p).__name__ == "VADProcessor" for p in processors) else 0
    ecn = 1 if any(type(p).__name__ == "EchoCancelIn" for p in processors) else 0
    echo_proc = processors[1] if ecn else None
    if sim_ref is not None and echo_proc is not None:
        sim_ref = echo_proc.ref
        sim_own = False
    g = 1 if any(type(p).__name__ == "TurnGate" for p in processors) else 0
    stt, tts = processors[1 + ecn + off], processors[3 + ecn + off + g]
    gate = processors[2 + ecn + off] if g else None
    if bargein_after_s is not None and hasattr(tts, "pace"):
        tts.pace = True
    bridge = next(p for p in processors if isinstance(p, SpeakStateBridge))
    from bus_feeder import SpeakStateBusFeeder

    feeder = SpeakStateBusFeeder(bridge)
    worker = build_worker(Pipeline(processors))
    runner = WorkerRunner(handle_sigint=False)
    with open(pcm_file, "rb") as _f:
        pcm = _f.read()
    if len(pcm) & 1:
        pcm = pcm[:-1]
    step = max(2, (sample_rate * 2 * 20 // 1000) & ~1)

    if off:  # real VAD: feed 16 kHz (Silero), add trailing silence, no injected stop
        import numpy as np
        x = np.frombuffer(pcm, dtype=np.int16).astype(np.float32)
        if sample_rate != 16000 and len(x) > 0:
            x = np.interp(np.arange(0, len(x), sample_rate / 16000.0), np.arange(len(x)), x)
        _trail_override = _parse_finite_float(setting("VS_VAD_TRAIL_S"), None, min_val=0.0, max_val=600.0)
        if _trail_override is not None:  # longer trailing mic silence, e.g. to feed a reply's echo back
            vad_trail_s = _trail_override
        x = np.concatenate([x, np.zeros(int(16000 * vad_trail_s))])
        pcm, sample_rate = x.astype(np.int16).tobytes(), 16000
        step = max(2, (sample_rate * 2 * 20 // 1000) & ~1)

    async def feed():
        import numpy as np
        t_feed0 = time.perf_counter()
        late = []
        end_queued = False
        try:
            for n, j in enumerate(range(0, len(pcm), step)):
                chunk = pcm[j:j + step]
                user_chunk = chunk  # clean user audio: end-of-speech must not be moved by simulated echo (cycle 076)
                # capture clock: a real mic is sample-locked and delivers each 20 ms frame at the end of its
                # capture window (due = t_feed0 + (n + 1) * 0.02), never 20 ms early. Waiting until due before
                # stamping/reading sim_ref keeps capture_end_t <= now so EchoCancelIn never reads future zeros
                # from PlaybackRef during paced TTS (barge-in).
                if paced:  # absolute schedule: a busy loop must not stretch the input (a mic would not)
                    due = t_feed0 + (n + 1) * 0.02
                    rem = due - time.perf_counter()
                    late.append(max(0.0, -rem))
                    if rem > 0:
                        await asyncio.sleep(rem)
                    t_cap = due
                else:
                    t_cap = time.perf_counter()
                if sim_ref is not None and sample_rate == 16000:
                    c0 = np.frombuffer(chunk, dtype=np.int16).astype(np.float64)
                    if sim_ir is None:
                        ech = sim_ref.read(t_cap - sim_delay, len(c0)) * sim_gain
                    else:
                        _h = sim_ref.read(t_cap - sim_delay, len(c0) + len(sim_ir) - 1)
                        ech = _convolve_valid_fft(_h, sim_ir, sim_ir_fft, sim_nfft) * sim_gain
                    if np.any(ech):
                        seen["sim_echo_frames"] = seen.get("sim_echo_frames", 0) + 1
                    chunk = np.clip(c0 + ech, -32768, 32767).astype(np.int16).tobytes()
                inf = InputAudioRawFrame(audio=chunk, sample_rate=sample_rate, num_channels=1)
                inf.metadata["capture_end_t"] = t_cap  # like a transport's capture stamp
                await worker.queue_frame(inf)
                c = np.frombuffer(user_chunk, dtype=np.int16).astype(np.float32)
                if len(c) and np.sqrt((c ** 2).mean()) >= 400:
                    seen["last_loud_t"] = time.perf_counter()
            seen["feed_max_late_ms"] = round(max(late) * 1000.0, 1) if late else 0.0
            if off:
                seen["stop_t"] = seen.get("last_loud_t") or time.perf_counter()
            else:
                seen["stop_t"] = time.perf_counter()
                await worker.queue_frame(VADUserStoppedSpeakingFrame())
            await asyncio.sleep(tail_s)
            await worker.queue_frame(EndFrame())
            end_queued = True
        finally:
            seen["fed_done"] = True
            fed_done_ev.set()
            if not end_queued:
                try:
                    await worker.queue_frame(CancelFrame())
                except Exception:
                    pass

    async def barge():
        try:
            if bargein_after_s is None:
                return
            waits = [asyncio.ensure_future(first_audio_ev.wait()), asyncio.ensure_future(fed_done_ev.wait())]
            try:
                await asyncio.wait(waits, return_when=asyncio.FIRST_COMPLETED)
            finally:
                for w in waits:
                    if not w.done():
                        w.cancel()
                await asyncio.gather(*waits, return_exceptions=True)
            if seen["first_audio_t"] is None or fed_done_ev.is_set():
                return
            if bargein_after_s > 0:
                try:
                    await asyncio.wait_for(fed_done_ev.wait(), timeout=bargein_after_s)
                    return  # feed ended before bargein_after_s elapsed
                except asyncio.TimeoutError:
                    pass
            seen["speaking_at_bargein"] = bool(getattr(tts, "speaking", False))
            seen["bargein_t"] = time.perf_counter()
            seen["frames_after_bargein"] = 0
            feeder.publish({"type": "bargein", "source": "run_file"})
            for _ in range(4000):
                if not getattr(tts, "speaking", False) or fed_done_ev.is_set():
                    if not getattr(tts, "speaking", False):
                        seen["bargein_to_tts_stop_ms"] = round(max(0.0, time.perf_counter() - seen["bargein_t"]) * 1000.0, 1)
                    break
                await asyncio.sleep(0.0005)
        finally:
            feeder.close()

    t0 = time.perf_counter()
    await runner.add_workers(worker)
    await asyncio.gather(runner.run(), feed(), feeder.run(), barge())
    first = seen["first_audio_t"]
    stop_t = seen.get("stop_t")
    if off:  # first reply audio that starts after the real end of speech
        # (a reply to an earlier mid-utterance turn can still be starting after the real end,
        # so count only audio that starts after the final VAD stop)
        last_vad_stop_t = seen.get("last_vad_stop_t")
        refs = [t for t in (stop_t, last_vad_stop_t) if t is not None]
        if refs:
            ref = max(refs)
            after = [t for t in seen.get("audio_starts", []) if t >= ref]
            first = after[0] if after else None
        else:
            first = None
    return {
        "ok": first is not None,
        "mode": MODE,
        "preload": preload,
        "components": [type(p).__name__ for p in processors],
        "fallbacks": dict(FALLBACKS),
        "paced": paced,
        "feed_max_late_ms": seen.get("feed_max_late_ms"),
        "end_of_speech_to_first_audio_out_ms": round((first - stop_t) * 1000.0, 1) if (first is not None and stop_t is not None) else None,
        # timeline (ms from run start) so a null v2v can be explained from the report (cycle 076)
        "v2v_timeline_ms": {"real_end_of_speech": None if stop_t is None else round((stop_t - t0) * 1000.0, 1),
                            "last_vad_stop": None if seen.get("last_vad_stop_t") is None else round((seen["last_vad_stop_t"] - t0) * 1000.0, 1),
                            "reply_audio_starts": [round((t - t0) * 1000.0, 1) for t in seen.get("audio_starts", [])]},
        "audio_out_ms": round(seen.get("audio_s", 0.0) * 1000.0, 1),
        "audio_out_bytes": seen["audio_bytes"],
        "run_wall_ms": round(max(0.0, time.perf_counter() - t0) * 1000.0, 1),
        "no_disk_speak_step": True,
        "stt_split": getattr(stt, "last_split", None),
        "transcript": (getattr(stt, "transcripts", None) or [None])[-1],
        "transcripts": list(getattr(stt, "transcripts", None) or []),
        "vad": None if not off else {
            "stop_secs": _parse_finite_float(setting("VS_VAD_STOP_SECS", "0.2"), 0.2, min_val=0.0, strict_min=True),
            "vad_stop_frames": seen.get("vad_stops", 0),
            "reply_audio_starts": len(seen.get("audio_starts", [])),
            "turn_grace_ms": gate.grace_ms if gate else None,
            "turns_released": gate.released if gate else None,
            "turns_merged": gate.merged_turns if gate else None,
            "turn_mode": gate.mode if gate else None,
            "turn_revoke_ms": gate.revoke_ms if gate else None,
            "vad_start_secs": setting("VS_VAD_START_SECS") or "pipecat default",
            "vad_confidence": setting("VS_VAD_CONFIDENCE") or "pipecat default",
            "gate_events": [(round((t - gate.events[0][0]) * 1000.0), e) for t, e in gate.events] if gate and gate.events else None,
            "replies_cancelled": gate.cancelled_replies if gate else None,
            "sim_echo": None if sim_ref is None else {"db": sim_db,
                "delay_ms": round(sim_delay * 1000), "rt60_ms": round(sim_rt60 * 1000), "frames_with_echo": seen.get("sim_echo_frames", 0),
                "label": "SIMULATED echo of modeled playback, not a real room"},
            "echo_guard": None if echo_proc is None else {"backend": echo_proc.backend, "mu": echo_proc.guard.mu, "psd_beta": getattr(echo_proc.guard, "psd_beta", None), "floor_rms": getattr(echo_proc.guard, "floor_rms", None), "postfilter": echo_proc.postfilter, "frames": echo_proc.frames,
                "max_residual_ratio_during_playback": round(echo_proc.max_ratio_during_playback, 3),
                "proc_ms_max": round(echo_proc.proc_ms_max, 2), "frames_clamped": echo_proc.clamped,
                "fg_copies": echo_proc.guard.copies, "copy_ratio": echo_proc.guard.copy_ratio, "copy_erle": echo_proc.guard.copy_erle, "capture_stamped_frames": echo_proc.stamped, "fg_resets": echo_proc.guard.resets,
                "fg_reset_dt_blocked": echo_proc.fg_reset_dt_blocked,
                "fg_copy_dt_blocked": echo_proc.fg_copy_dt_blocked, "copy_dt_k": echo_proc.copy_dt_k,
                "level_soft_knee": echo_proc.level_soft_knee,
                "level_soft_knee_floor": echo_proc.level_soft_knee_floor,
                "level_soft_knee_release": echo_proc.level_soft_knee_release,
                "level_soft_knee_erl_ref": echo_proc.level_soft_knee_erl_ref,
                "level_soft_knee_max_ratio": echo_proc.level_soft_knee_max_ratio,
                "level_cut_release": echo_proc.level_cut_release,
                "level_cut_released": echo_proc.level_cut_released,
                "level_soft_frames": echo_proc.level_soft_frames,
                "level_soft_release_frames": echo_proc.level_soft_release_frames,
                "level_soft_erl_tightened": echo_proc.level_soft_erl_tightened,
                "level_soft_lo_capped": echo_proc.level_soft_lo_capped,
                "postfilter_dt_scale": echo_proc.postfilter_dt_scale,
                "postfilter_dt_scaled": echo_proc.postfilter_dt_scaled,
                "dt_bypass_ratio": echo_proc.dt_bypass_ratio,
                "dt_bypass_min_erl": echo_proc.dt_bypass_min_erl,
                "dt_bypassed": echo_proc.dt_bypassed,
                "res_suppressed_frames": echo_proc.suppressed, "taps_ms": echo_proc.guard.L * 1000 // 16000,
                "dual": echo_proc.guard.dual, "res_k": echo_proc.res_k,
                "res_rho": echo_proc.res_rho, "corr_gated_frames": echo_proc.corr_gated, "last_echo_lag_ms": None if echo_proc.last_lag is None else echo_proc.last_lag / 16,
                "level_k": echo_proc.level_k, "level_tau_ms": echo_proc.level_tau_ms, "level_gated_frames": echo_proc.level_gated,
                "lag_jumps_blocked": echo_proc.lag_jumps_blocked,
                "level_cold_erle_db": echo_proc.level_cold_erle_db, "level_cold_total_db": echo_proc.level_cold_total_db, "res_gain_erl_ref": echo_proc.res_gain_erl_ref, "aec_converged": echo_proc._aec_converged,
                "level_unlocked_frames": echo_proc.level_unlocked_frames,
                "level_erl": None if echo_proc._level_erl is None else round(echo_proc._level_erl, 4)},
            "heard_ms_before_first_interrupt": seen.get("heard_ms_before_first_interrupt"),
            "queued_unplayed_ms_at_first_interrupt": seen.get("queued_unplayed_ms_at_first_interrupt"),
            "audio_ms_out_before_first_interrupt": seen.get("audio_ms_at_first_interrupt"),
            "last_speech_to_vad_stop_ms": seen.get("last_speech_to_vad_stop_ms"),
            "trail_silence_ms": round(vad_trail_s * 1000.0),
            "metric_note": "end_of_speech_to_first_audio_out_ms: from the last fed frame >= 400 RMS (real end of speech) to the first reply audio that starts after the final VAD stop; no injected stop"},
        "bargein": None if bargein_after_s is None else {
            "after_first_audio_s": bargein_after_s,
            "speaking_at_bargein": seen.get("speaking_at_bargein"),
            "bargein_to_tts_stop_ms": seen.get("bargein_to_tts_stop_ms"),
            "audio_frames_out_after_bargein": seen.get("frames_after_bargein"),
            "bus_interrupts": feeder.interrupts,
        },
    }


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
        "stt_settings": next(({"prefix": p.prefix, "chunk_auto": p.chunk_auto, "chunk_s": p.chunk_s}
                              for p in processors if hasattr(p, "prefix")), None),
        "fallbacks": dict(FALLBACKS),
        "pipecat_ai": "1.15.0",
        "note": "skeleton only; live Whisper STT/TTS needs XAI_VOICE_API_KEY (or Whisper stack)",
    }


def main(argv: Sequence[str] | None = None) -> int:
    if isinstance(argv, (str, bytes, bytearray, memoryview)):
        print("usage: loop.py [options] (argv must be a sequence of args, not str/bytes)", file=sys.stderr)
        return 2
    parser = argparse.ArgumentParser(description="Voice Stream whisper_loop skeleton")
    parser.add_argument(
        "--dry-construct",
        action="store_true",
        help="Build pipeline/worker and print JSON; no live audio",
    )
    parser.add_argument("--preload", action="store_true",
                        help="Load the env-selected real models at startup and print load timings")
    parser.add_argument("--sequential", action="store_true", help="With --preload, load one at a time")
    parser.add_argument("--run-file", metavar="PCM", help="Local live run on a 16-bit mono PCM file (24 kHz)")
    parser.add_argument("--unpaced", action="store_true", help="With --run-file, feed input as fast as possible")
    parser.add_argument("--bargein-after", type=float, metavar="S",
                        help="With --run-file, barge in S seconds after the first audio out")
    args = parser.parse_args(list(argv) if argv is not None else None)
    if args.run_file:
        import asyncio
        import json

        result = asyncio.run(run_file(args.run_file, paced=not args.unpaced, bargein_after_s=args.bargein_after))
        print(json.dumps(result, indent=2, allow_nan=False))
        return 0 if isinstance(result, Mapping) and result.get("ok") is True else 1
    if args.preload:
        import json

        print(json.dumps(preload_models(parallel=not args.sequential), indent=2, allow_nan=False))
        return 0
    if args.dry_construct:
        import json

        result = dry_construct()
        print(json.dumps(result, indent=2, allow_nan=False))
        return 0 if isinstance(result, Mapping) and result.get("ok") is True else 1
    print(
        "Live run not wired yet. Use: python -m loop --dry-construct",
        file=sys.stderr,
    )
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
