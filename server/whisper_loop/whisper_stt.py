"""Real local STT for whisper_loop: faster-whisper over buffered InputAudioRawFrame audio.

Optional: used only when faster-whisper imports (see loop.make_stt). Audio stays in memory
(no disk write). On VADUserStoppedSpeakingFrame / UserStoppedSpeakingFrame the buffered
turn is resampled to 16 kHz and transcribed in a worker thread, then a TranscriptionFrame
is pushed. last_latency_ms = end-of-speech frame seen -> TranscriptionFrame pushed.
"""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
import math
import os
import re

from loguru import logger
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from loop_profile import setting
from faster_whisper import WhisperModel
from pipecat.frames.frames import (
    CancelFrame,
    EndFrame,
    Frame,
    InputAudioRawFrame,
    InterruptionFrame,
    TranscriptionFrame,
    UserStartedSpeakingFrame,
    UserStoppedSpeakingFrame,
    VADUserStartedSpeakingFrame,
    VADUserStoppedSpeakingFrame,
)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor

_MODELS = Path(__file__).resolve().parents[2] / ".models"
_CACHE: dict[str, WhisperModel] = {}
_CACHE_LOCK = threading.Lock()
DEFAULT_MAX_BUFFER_S = 60.0
TURN_SRC_KEY = "vs_turn_src_id"
_MAX_TEXT_CHARS = 32_768
_MIN_SAMPLE_RATE = 100
_MAX_SAMPLE_RATE = 1_000_000
_MAX_WHISPER_THREADS = 64
_MAX_CHUNK_S = 30
_MAX_MODEL_NAME_CHARS = 4096


def _finite_float(val: object, default: float, lo: float | None = None, hi: float | None = None) -> float:
    if isinstance(val, (bool, np.bool_)):
        return default
    try:
        x = float(val)  # type: ignore[arg-type]
    except (TypeError, ValueError, OverflowError):
        return default
    if not math.isfinite(x):
        return default
    if lo is not None and x < lo:
        x = lo
    if hi is not None and x > hi:
        x = hi
    return x


def _opt_finite_metric(val: object) -> float | None:
    if isinstance(val, (bool, np.bool_)):
        return None
    try:
        x = float(val)  # type: ignore[arg-type]
    except (TypeError, ValueError, OverflowError):
        return None
    return x if math.isfinite(x) else None


def _has_control_chars(s: str) -> bool:
    return any(ord(ch) < 32 or ord(ch) == 127 for ch in s)


def _validate_model_name(name: object) -> str:
    if not isinstance(name, str):
        raise ValueError(f"whisper model name must be a non-empty str, got {type(name).__name__}")
    s = name.strip()
    if not s or len(s) > _MAX_MODEL_NAME_CHARS or _has_control_chars(s):
        raise ValueError(f"invalid whisper model name: {name!r}")
    return s


def _sanitize_model_name(val: object) -> str:
    if not isinstance(val, str):
        return ""
    s = val.strip()
    if not s or len(s) > _MAX_MODEL_NAME_CHARS or _has_control_chars(s):
        return ""
    return s


def _valid_cut_id(val: object) -> int | None:
    if isinstance(val, (bool, np.bool_)):
        return None
    if isinstance(val, (int, np.integer)):
        iv = int(val)
        return iv if 0 <= iv <= sys.maxsize else None
    if isinstance(val, (float, np.floating)):
        try:
            f = float(val)
        except (TypeError, ValueError, OverflowError):
            return None
        if not math.isfinite(f):
            return None
        iv = int(f)
        return iv if 0 <= iv <= sys.maxsize else None
    return None


def _valid_sample_rate(val: object) -> int | None:
    if isinstance(val, (bool, np.bool_)):
        return None
    if isinstance(val, (int, np.integer)):
        rate_i = int(val)
    elif isinstance(val, (float, np.floating)):
        try:
            f = float(val)
        except (TypeError, ValueError, OverflowError):
            return None
        if not math.isfinite(f):
            return None
        rate_i = int(f)
    else:
        return None
    return rate_i if _MIN_SAMPLE_RATE <= rate_i <= _MAX_SAMPLE_RATE else None


def _pcm16_bytes(pcm: object) -> bytes:
    if isinstance(pcm, bytes):
        raw = pcm
    elif isinstance(pcm, bytearray):
        raw = bytes(pcm)
    elif isinstance(pcm, memoryview):
        try:
            raw = pcm.cast("B").tobytes()
        except (TypeError, ValueError):
            try:
                raw = pcm.tobytes()
            except (TypeError, ValueError):
                return b""
    else:
        return b""
    return raw[:-1] if (len(raw) & 1) else raw


def _pcm16_f32(pcm: object) -> np.ndarray:
    raw = _pcm16_bytes(pcm)
    if not raw:
        return np.zeros(0, dtype=np.float32)
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32)


def stt_threads() -> int:
    """CPU threads for faster-whisper: VS_WHISPER_THREADS if set, else min(4, cores).
    probe-results/whisper_stt_tail_cost.json: 8 threads had a lower median than 4 on this
    8-core shared box but much worse outliers, so 4 stays the default."""
    v = (setting("VS_WHISPER_THREADS") or "").strip()
    if v.isascii() and v.isdigit():
        n = int(v)
        if n > 0:
            return min(n, _MAX_WHISPER_THREADS)
    return min(4, os.cpu_count() or 1)


_COMPUTE_TYPES = ("int8", "float32", "int8_float32", "int16")


_DEFAULT_COMPUTE_TYPE = "float32"  # cycle 834: speak-path default (was int8)


def stt_compute_type() -> str:
    """VS_WHISPER_COMPUTE_TYPE (default float32 since cycle 834; int8 is the opt-out). Cycle 831: CTranslate2 int8 on CPU is not run-to-run
    deterministic (21-28/120 back-to-back text mismatches, rare byte-token runaways); float32 was 0/120
    at ~+140 ms p50 per base.en decode; c832+c833 float32: 24 two-lane runs, 241 decodes, 0 garbled.
    Unknown values fall back to the default."""
    v = os.environ.get("VS_WHISPER_COMPUTE_TYPE", "").strip().lower()
    return v if v in _COMPUTE_TYPES else _DEFAULT_COMPUTE_TYPE


def load_model(name: str = "tiny.en") -> WhisperModel:
    clean = _validate_model_name(name)
    with _CACHE_LOCK:
        ct = stt_compute_type()
        # Cycle 832/834: the cache key carries the compute type for non-default types only.
        key = clean if ct == _DEFAULT_COMPUTE_TYPE else f"{clean}@{ct}"
        if key not in _CACHE:
            _CACHE[key] = WhisperModel(clean, device="cpu", compute_type=ct,
                                       cpu_threads=stt_threads(),
                                       download_root=str(_MODELS))
        return _CACHE[key]


def warmup_model(name: str = "tiny.en") -> float:
    """Run a short silent first-inference pass so CTranslate2/CPU kernels are hot before Turn 1."""
    t0 = time.perf_counter()
    model = load_model(name)
    list(
        model.transcribe(
            np.zeros(4000, dtype=np.float32),
            language="en",
            beam_size=1,
            vad_filter=False,
            condition_on_previous_text=False,
        )[0]
    )
    return round(max(0.0, time.perf_counter() - t0) * 1000.0, 1)


def to_16k(pcm16: bytes, rate: int) -> np.ndarray:
    if isinstance(rate, (bool, np.bool_)):
        return np.zeros(0, dtype=np.float32)
    try:
        rate_f = float(rate)
    except (TypeError, ValueError, OverflowError):
        return np.zeros(0, dtype=np.float32)
    if not math.isfinite(rate_f) or rate_f < _MIN_SAMPLE_RATE or rate_f > _MAX_SAMPLE_RATE:
        return np.zeros(0, dtype=np.float32)
    x = _pcm16_f32(pcm16) / 32768.0
    if rate_f == 16000.0 or len(x) == 0:
        return x
    n = int(len(x) * 16000.0 / rate_f)
    if n <= 0:
        return np.zeros(0, dtype=np.float32)
    if len(x) == 1:
        return np.full(n, x[0], dtype=np.float32)
    return np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x).astype(np.float32)


_DUMP_SEQ = [0]


_GARBLE_BAD = re.compile(r"[\[\]{}<>\\|=_^~`]")
_GARBLE_MIXED = re.compile(r"[A-Za-z]+\d{2,}[A-Za-z]+|\d+[A-Za-z]+\d+")


def _slow_decode_ms() -> float:
    """VS_WHISPER_SLOW_DECODE_MS (default 3000): a decode longer than this logs a warning."""
    try:
        return float(os.environ.get("VS_WHISPER_SLOW_DECODE_MS", "") or 3000.0)
    except ValueError:
        return 3000.0


def _looks_garbled(text: str) -> bool:
    """True for a decode that is not speech text: markup/bracket chars, letter-digit-letter
    tokens like 'dL579Balt', or under 80% letters/space/basic punctuation.
    VS_WHISPER_GARBLE_GATE=0 turns it off."""
    if os.environ.get("VS_WHISPER_GARBLE_GATE", "").strip() == "0":
        return False
    t = (text or "").strip()
    if not t:
        return False
    if _GARBLE_BAD.search(t) or _GARBLE_MIXED.search(t):
        return True
    ok = sum(1 for c in t if c.isalpha() or c.isdigit() or c in " ,.?!'-:;%$&\"")
    return ok / len(t) < 0.8


def _repeat_run_min() -> int:
    """VS_WHISPER_REPEAT_RUN (default 5; 0 = off): consecutive identical words that mark a decode loop."""
    try:
        return max(0, int(os.environ.get("VS_WHISPER_REPEAT_RUN", "") or 5))
    except ValueError:
        return 5


def _has_word_run(text: str) -> bool:
    """Cycle 826: True for a short-loop decode like 'and you you you you you' (seen on 3G handoff turn 2).
    Short text keeps compression_ratio under the gate, so this catches what the ratio misses:
    >= VS_WHISPER_REPEAT_RUN identical words in a row that make up at least half the words."""
    n = _repeat_run_min()
    if n <= 0:
        return False
    words = [w for w in re.sub(r"[^a-z0-9' ]+", " ", (text or "").lower()).split() if w]
    if len(words) < n:
        return False
    best = run = 1
    for a, b in zip(words, words[1:]):
        run = run + 1 if a == b else 1
        best = max(best, run)
    return best >= n and best * 2 >= len(words)


def _seg_summary(segs) -> list[dict]:
    """Raw (pre-filter) segment fields for the debug dump; tolerant of fakes/missing attrs."""
    out = []
    for s in segs or []:
        row = {"t": str(getattr(s, "text", ""))[:200]}
        for k, a in (("nsp", "no_speech_prob"), ("lp", "avg_logprob"), ("cr", "compression_ratio")):
            v = _opt_finite_metric(getattr(s, a, None))
            row[k] = None if v is None else round(v, 3)
        out.append(row)
    return out


def _maybe_dump_stt_input(audio: np.ndarray, text: str, model_name: str, segs=None, retry_segs=None,
                          retry_text: str | None = None, decode_ms: float | None = None,
                          decode_stats: dict | None = None) -> None:
    """Opt-in debug (VS_WHISPER_DUMP_DIR): save each exact STT input buffer (float32 16 kHz .npy) + text.

    Off by default; never raises into the pipeline.
    """
    d = os.environ.get("VS_WHISPER_DUMP_DIR", "").strip()
    if not d:
        return
    try:
        import json as _json
        out = Path(d)
        out.mkdir(parents=True, exist_ok=True)
        _DUMP_SEQ[0] += 1
        name = f"stt_{_DUMP_SEQ[0]:04d}.npy"
        np.save(out / name, np.asarray(audio, dtype=np.float32))
        with open(out / "index.jsonl", "a", encoding="utf-8") as fh:
            row = {"file": name, "secs": round(len(audio) / 16000.0, 3), "model": model_name, "text": text}
            # Cycle 827: raw segments so an empty turn shows which gate dropped what.
            if segs is not None:
                row["raw"] = _seg_summary(segs)
            if decode_ms is not None:
                row["decode_ms"] = decode_ms
            if decode_stats:
                row["decode_stats"] = decode_stats
            if retry_segs is not None:
                row["retry_raw"] = _seg_summary(retry_segs)
                row["retry_text"] = retry_text
            fh.write(_json.dumps(row) + "\n")
    except Exception:
        pass


def join_parts(parts: list[str]) -> str:
    """Join prefix-commit pieces as one sentence: Whisper ends each piece with a sentence break
    and capitalises the next, which the full-buffer transcript does not have at a pause."""
    if parts is None or isinstance(parts, (str, bytes, bytearray, memoryview)):
        return ""
    try:
        it = iter(parts)
    except TypeError:
        return ""
    out = ""
    for p in it:
        if not isinstance(p, str):
            continue
        p = p.strip()
        if not p:
            continue
        if out:
            out = out.rstrip(".!?…")
            w = p.split(" ", 1)[0]
            if w[:1].isupper() and w.rstrip(",.!?") != "I" and not w[1:2].isupper():
                p = p[0].lower() + p[1:]
            out += " " + p
        else:
            out = p
    return out.strip()


class FasterWhisperSTT(FrameProcessor):
    def __init__(self, model: str | None = None, user_id: str = "user", prefix: bool | None = None,
                 pause_ms: float = 300.0, silence_rms: float = 400.0,
                 min_prefix_voiced_ms: float | None = None,
                 max_no_speech_prob: float | None = None,
                 min_avg_logprob: float | None = None,
                 logprob_min_no_speech: float | None = None,
                 min_audio_rms: float | None = None,
                 max_compression_ratio: float | None = None,
                 temperature: float | None = None,
                 trim_lead_silence: bool | None = None,
                 max_buffer_s: float = DEFAULT_MAX_BUFFER_S, **kwargs):
        super().__init__(**kwargs)
        raw_model = _sanitize_model_name(model)
        env_model = _sanitize_model_name(setting("VS_WHISPER_MODEL"))
        self.model_name = raw_model or env_model or "tiny.en"
        clean_uid = user_id.strip() if isinstance(user_id, str) else ""
        self.user_id = clean_uid if (clean_uid and not _has_control_chars(clean_uid)) else "user"
        # Encoder window in seconds (opt-in, VS_WHISPER_CHUNK): a number (e.g. 10), or "auto" for the
        # smallest whole-second window that fits the audio plus 1 s (5 to 30 s). Unset keeps 30 s.
        c = setting("VS_WHISPER_CHUNK").strip().lower()
        self.chunk_auto = c == "auto"
        self.chunk_s = min(int(c), _MAX_CHUNK_S) if c.isascii() and c.isdigit() and int(c) > 0 else None
        self._buf = bytearray()
        self._rate = 16000
        self.last_latency_ms: float | None = None
        self.transcripts: list[str] = []
        # Prefix commit (opt-in, VS_WHISPER_PREFIX=1): when the caller pauses mid-utterance
        # (>= pause_ms below silence_rms), the audio up to the pause is transcribed in the
        # background while they keep talking, so at end of speech only the tail is left.
        self.prefix = bool(prefix) if prefix is not None else setting("VS_WHISPER_PREFIX").strip() == "1"
        self.pause_ms = _finite_float(pause_ms, 300.0, lo=0.0)
        self.silence_rms = _finite_float(silence_rms, 400.0, lo=0.0)
        # Minimum voiced audio before a pause/spec commit may cut a prefix. Explicit arg wins, then
        # VS_WHISPER_MIN_PREFIX_MS (opt-in, 0..10000), else 160 ms. Longer values avoid splitting a short
        # phrase at an early gap (cycle 775: JFK split at a 200 ms hangover raised WER to ~0.43).
        if min_prefix_voiced_ms is None:
            _mp = os.environ.get("VS_WHISPER_MIN_PREFIX_MS", "").strip()
            min_prefix_voiced_ms = float(_mp) if _mp.isascii() and _mp.isdigit() and int(_mp) <= 10000 else 160.0
        self.min_prefix_voiced_ms = _finite_float(min_prefix_voiced_ms, 160.0, lo=0.0)
        self._commit = 0          # byte offset already handed to a prefix job
        self._silent_ms = 0.0
        self._voiced = False      # speech seen since the last commit
        self._voiced_ms = 0.0     # voiced audio accumulated since the last commit
        self._vad_seen = False    # True once any VAD/User start or stop frame has been observed
        self._in_speech = False   # True between VAD/User started and stopped frames
        self._turn_gen = 0        # bumped on VAD start / disconnect reset to drop superseded in-flight STT
        self.superseded_turns = 0
        self._jobs: list[asyncio.Task] = []
        self.prefix_commits = 0
        # Opt-in (VS_WHISPER_TRIM_TAIL=1): drop leading silence from the tail left at end of
        # speech before transcribing it (the pause that triggered the commit carries over).
        self.trim_tail = os.environ.get("VS_WHISPER_TRIM_TAIL", "").strip() == "1"
        # Opt-in (VS_WHISPER_TRIM_LEAD=1): trim leading gated-echo/idle silence from single-segment
        # turns (keeping 500 ms pre-roll) and compact >10 s idle silence so multi-turn hands-free
        # sessions do not feed seconds of zeros into Whisper.
        self.trim_lead_silence = (
            bool(trim_lead_silence) if trim_lead_silence is not None
            else os.environ.get("VS_WHISPER_TRIM_LEAD", "").strip() == "1"
        )
        self.lead_trimmed_ms: float = 0.0
        self.last_split: dict | None = None  # end-of-speech STT breakdown, ms
        # Speculative tail (opt-in, VS_WHISPER_SPEC_MS=<ms>): after that much silence, start
        # transcribing the audio since the last commit in the background. If no speech follows
        # before end of speech, that result is the tail (STT is a fixed ~250 ms per call, so this
        # moves it into the VAD stop wait). A later pause commit over the same range reuses it.
        v = setting("VS_WHISPER_SPEC_MS").strip()
        spec_val: float | None = None
        if v:
            try:
                parsed = float(v)
                if math.isfinite(parsed) and parsed > 0:
                    spec_val = parsed
            except ValueError:
                spec_val = None
        self.spec_ms = spec_val
        self._spec: tuple[int, int, asyncio.Task] | None = None  # (start, end, job)
        self.spec_hits = 0
        self.spec_misses = 0
        self.spec_skipped = 0
        self.spec_promoted = 0
        self.spec_reused = 0  # spec job absorbed by a pause (prefix) commit over the same range
        self.spec_promote = setting("VS_WHISPER_SPEC_PROMOTE").strip() == "1"  # opt-in
        # Cycle 926: opt-in promotion in spec-only mode (no VS_WHISPER_PREFIX). c925 measured spec-miss
        # turns at VAD-stop->first-audio p50 1493 vs off 1113: the retired spec thread keeps the CPU
        # while the full tail decodes. Promoting keeps that work as a committed prefix instead.
        self.spec_promote_speconly = setting("VS_WHISPER_SPEC_PROMOTE_SPECONLY").strip() == "1"
        self.spec_turn_stale_busy = 0
        # Cycle 927: c926 logs showed every spec miss was a turn-end rejection, not resumed speech: one
        # 20 ms window >= silence_rms in the post-spec remainder (reverb/ambient) discarded a spec job that
        # covered the same words, and the full tail decode then ran beside it. Opt-in: require this many ms
        # of consecutive above-threshold 20 ms windows before the remainder counts as speech (0 = c921).
        _tv = setting("VS_WHISPER_SPEC_TAIL_MIN_VOICED_MS").strip()
        self.spec_tail_min_voiced_ms = float(_tv) if _tv.isascii() and _tv.isdigit() and int(_tv) <= 1000 else 0.0  # turns that started their tail decode with a stale spec thread busy
        # Cycle 928: c927 diag showed the remaining spec misses are why=resumed: one loud chunk in the
        # trailing silence (ambient/reverb) retired a spec that covered the same words. Opt-in: hold the
        # spec until this many ms of consecutive loud audio arrive; silence returning keeps it (0 = c921).
        _rm = setting("VS_WHISPER_SPEC_RESUME_MIN_MS").strip()
        self.spec_resume_min_ms = float(_rm) if _rm.isascii() and _rm.isdigit() and int(_rm) <= 1000 else 0.0
        self._resume_loud_ms = 0.0
        self.spec_resume_held = 0  # loud chunks absorbed without retiring the pending spec
        # Cycle 932: c931 showed spec-sourced transcripts drop word-final fricatives ("Americans" kept
        # 27/150 vs 18/24 full-tail): the spec segment ends abruptly 120 ms into silence. Opt-in:
        # append this many ms of zero samples to the spec segment before decoding (0 = c931).
        _pd = setting("VS_WHISPER_SPEC_PAD_MS").strip()
        self.spec_pad_ms = float(_pd) if _pd.isascii() and _pd.isdigit() and int(_pd) <= 1000 else 0.0
        self._skip_noted = False
        self._stale: list[asyncio.Task] = []  # stale spec jobs whose thread may still be busy
        # Hallucination guard (opt-in via env vars or constructor args): drop Whisper segments
        # with high no_speech_prob or low avg_logprob (e.g. "Thank you." on 3G reverb tails),
        # and optionally short-circuit near-silent VAD blips before running Whisper.
        self.max_no_speech_prob = self._parse_opt_float(
            max_no_speech_prob, "VS_WHISPER_MAX_NO_SPEECH"
        )
        self.min_avg_logprob = self._parse_opt_float(
            min_avg_logprob, "VS_WHISPER_MIN_LOGPROB"
        )
        self.logprob_min_no_speech = self._parse_opt_float(
            logprob_min_no_speech, "VS_WHISPER_LOGPROB_MIN_NO_SPEECH"
        )
        self.min_audio_rms = self._parse_opt_float(
            min_audio_rms, "VS_WHISPER_MIN_RMS"
        )
        self.max_compression_ratio = self._parse_opt_float(
            max_compression_ratio, "VS_WHISPER_MAX_COMPRESSION_RATIO"
        )
        self.temperature = self._parse_opt_float(
            temperature, "VS_WHISPER_TEMPERATURE"
        )
        self.filtered_segments = 0
        self.filtered_silence_calls = 0
        self.repetition_retries = 0
        self.errors = 0
        self.max_buffer_s = _finite_float(max_buffer_s, DEFAULT_MAX_BUFFER_S, lo=1.0, hi=600.0)
        self.buffer_trims = 0

    @staticmethod
    def _parse_opt_float(explicit: float | None, env_key: str) -> float | None:
        if explicit is not None:
            if isinstance(explicit, (bool, np.bool_)):
                return None
            try:
                val = float(explicit)
            except (TypeError, ValueError, OverflowError):
                return None
            return val if math.isfinite(val) else None
        raw = os.environ.get(env_key, "").strip()
        if not raw:
            return None
        try:
            val = float(raw)
        except (ValueError, OverflowError):
            return None
        return val if math.isfinite(val) else None

    def _filter_segments(self, segs) -> str:
        kept: list[str] = []
        for s in segs:
            raw_txt = getattr(s, "text", None)
            txt = raw_txt.strip() if isinstance(raw_txt, str) else ""
            if not txt:
                continue
            nsp = _opt_finite_metric(getattr(s, "no_speech_prob", None))
            if self.max_no_speech_prob is not None and nsp is not None and nsp > self.max_no_speech_prob:
                self.filtered_segments += 1
                continue
            alp = _opt_finite_metric(getattr(s, "avg_logprob", None))
            if self.min_avg_logprob is not None and alp is not None and alp < self.min_avg_logprob:
                # Joint gate: when logprob_min_no_speech is set, preserve low-no_speech_prob
                # degraded speech (e.g. 8 kHz 3G packet-dropped turns) while still dropping
                # silence/reverb hallucinations (nsp >= gate) or extreme gibberish (< min - 0.8).
                gate = self.logprob_min_no_speech
                if gate is None or nsp is None or nsp >= gate or alp < (self.min_avg_logprob - 0.8):
                    self.filtered_segments += 1
                    continue
            cr = _opt_finite_metric(getattr(s, "compression_ratio", None))
            if self.max_compression_ratio is not None and cr is not None and cr > self.max_compression_ratio:
                self.filtered_segments += 1
                continue
            if _looks_garbled(txt):
                # Cycle 817: drop non-linguistic decodes (e.g. ']),dL579Balt' seen once on handoff 3G)
                self.garbled_segments = getattr(self, "garbled_segments", 0) + 1
                continue
            if _has_word_run(txt):
                self.word_run_segments = getattr(self, "word_run_segments", 0) + 1
                self._last_word_run = True
                logger.debug(f"VS-STT word-run gate dropped text={txt[:80]!r}")
                continue
            kept.append(txt)
            if sum(len(k) for k in kept) >= _MAX_TEXT_CHARS:
                break
        joined = " ".join(kept).strip()
        return joined[:_MAX_TEXT_CHARS].rstrip() if len(joined) > _MAX_TEXT_CHARS else joined

    def _has_speech_repetition_loop(self, segs) -> bool:
        """True when greedy temperature=0 decoding dropped real speech due to a repetition loop."""
        if self.max_compression_ratio is None:
            return False
        nsp_cap = (
            self.logprob_min_no_speech
            if self.logprob_min_no_speech is not None
            else (self.max_no_speech_prob if self.max_no_speech_prob is not None else 0.45)
        )
        for s in segs:
            cr = _opt_finite_metric(getattr(s, "compression_ratio", None))
            if cr is None or cr <= self.max_compression_ratio:
                continue
            nsp = _opt_finite_metric(getattr(s, "no_speech_prob", None))
            if nsp is None or nsp < nsp_cap:
                return True
        return False

    def _transcribe(self, audio: np.ndarray) -> str:
        if len(audio) == 0:
            if self.min_audio_rms is not None and 0.0 < self.min_audio_rms:
                self.filtered_silence_calls += 1
            return ""
        if not np.all(np.isfinite(audio)):
            audio = np.nan_to_num(audio, nan=0.0, posinf=1.0, neginf=-1.0)
        if self.min_audio_rms is not None:
            rms = float(np.sqrt(np.mean(audio ** 2)))
            if rms < self.min_audio_rms:
                self.filtered_silence_calls += 1
                return ""
        extra: dict = {}
        if (w := self.window_for(audio)):
            extra["chunk_length"] = w
        if self.temperature is not None:
            extra["temperature"] = self.temperature
        model = load_model(self.model_name)
        # Cycle 818 decode watchdog: log start/end of every decode so a stalled turn shows where it hangs.
        n = self.decode_count = getattr(self, "decode_count", 0) + 1
        secs = len(audio) / 16000.0
        logger.debug(f"VS-STT decode#{n} start audio={secs:.2f}s model={self.model_name}")
        _t = time.perf_counter()
        # Cycle 830: process/thread CPU vs wall + token count, to tell a starved decode from one
        # that computes more (garbled live decodes run ~2x wall while replaying clean offline).
        _cpu0, _thr0 = time.process_time(), time.thread_time()
        _nthreads = threading.active_count()
        segs, _ = model.transcribe(
            audio, language="en", beam_size=1, vad_filter=False, condition_on_previous_text=False,
            **extra)
        seg_list = list(segs)
        self._last_word_run = False
        text = self._filter_segments(seg_list)
        ms = (time.perf_counter() - _t) * 1000.0
        self.last_decode_stats = _st = {
            "wall_ms": round(ms, 1),
            "proc_cpu_ms": round((time.process_time() - _cpu0) * 1000.0, 1),
            "thread_cpu_ms": round((time.thread_time() - _thr0) * 1000.0, 1),
            "tokens": sum(len(getattr(x, "tokens", None) or []) for x in seg_list),
            "segments": len(seg_list),
            "py_threads": _nthreads,
            # cycle 868: decoder confidence, to test whether post-turn-3 echo turns decode with low confidence
            "min_logprob": round(min((float(getattr(x, "avg_logprob", 0.0)) for x in seg_list), default=0.0), 3),
            "max_nospeech": round(max((float(getattr(x, "no_speech_prob", 0.0)) for x in seg_list), default=0.0), 3),
            "max_cratio": round(max((float(getattr(x, "compression_ratio", 0.0)) for x in seg_list), default=0.0), 2),
        }
        self.last_decode_ms = round(ms, 1)
        self.max_decode_ms = round(max(getattr(self, "max_decode_ms", 0.0), ms), 1)
        if ms > _slow_decode_ms():
            self.slow_decodes = getattr(self, "slow_decodes", 0) + 1
            logger.warning(f"VS-STT decode#{n} SLOW {ms:.0f}ms audio={secs:.2f}s text_len={len(text)} stats={_st}")
        else:
            logger.debug(f"VS-STT decode#{n} end {ms:.0f}ms text_len={len(text)} stats={_st}")
        first_text, retry_list = text, None
        if (
            not text
            and self.temperature == 0.0
            and self.max_compression_ratio is not None
            and (self._has_speech_repetition_loop(seg_list) or self._last_word_run)
        ):
            self.repetition_retries += 1
            retry_extra = {**extra, "temperature": 0.2, "repetition_penalty": 1.1}
            retry_segs, _ = model.transcribe(
                audio, language="en", beam_size=1, vad_filter=False, condition_on_previous_text=False,
                **retry_extra)
            retry_list = list(retry_segs)
            text = self._filter_segments(retry_list)
            logger.debug(f"VS-STT decode#{n} repetition retry text_len={len(text)}")
        if not text and seg_list:
            # Cycle 827: an empty turn from non-empty raw output is otherwise invisible in the log.
            logger.warning(f"VS-STT decode#{n} all segments gated: raw={_seg_summary(seg_list)}"
                           + (f" retry_raw={_seg_summary(retry_list)}" if retry_list is not None else ""))
        _maybe_dump_stt_input(audio, first_text, self.model_name, segs=seg_list, retry_segs=retry_list,
                              retry_text=text if retry_list is not None else None, decode_ms=self.last_decode_ms,
                              decode_stats=getattr(self, "last_decode_stats", None))
        return text

    def window_for(self, audio: np.ndarray) -> int | None:
        if self.chunk_auto:
            return int(min(30, max(5, math.ceil(len(audio) / 16000.0) + 1)))
        return self.chunk_s

    def _lead_silence_bytes(self, pcm: bytes) -> int:
        """Bytes of leading 20 ms frames below silence_rms, keeping 100 ms before speech."""
        x = _pcm16_f32(pcm)
        f = max(1, self._rate * 20 // 1000)
        i = 0
        while i + f <= len(x) and np.sqrt((x[i:i + f] ** 2).mean()) < self.silence_rms:
            i += f
        i = max(0, i - 5 * f)
        return i * 2

    def _trim_lead_silence(self, pcm: bytes, threshold_rms: float = 200.0, preroll_ms: float = 500.0) -> bytes:
        """Drop leading 20 ms frames below min(silence_rms, threshold_rms), keeping preroll_ms.

        Returns pcm unchanged if no frame reaches the threshold (preserves very quiet whispers
        so min_audio_rms / hallucination guard decides without clipping).
        """
        if len(pcm) < 2:
            return pcm
        x = _pcm16_f32(pcm)
        f = max(1, self._rate * 20 // 1000)
        thresh = min(self.silence_rms, _finite_float(threshold_rms, 200.0, lo=0.0))
        i = 0
        found = False
        while i + f <= len(x):
            if float(np.sqrt((x[i:i + f] ** 2).mean())) >= thresh:
                found = True
                break
            i += f
        if not found:
            return pcm
        preroll_frames = max(1, int(round(_finite_float(preroll_ms, 500.0, lo=0.0) / 20.0)))
        cut = max(0, i - preroll_frames * f) * 2
        return pcm[cut:] if cut > 0 else pcm

    def _has_speech(self, pcm: bytes, min_run_ms: float = 0.0) -> bool:
        x = _pcm16_f32(pcm)
        if len(x) == 0:
            return False
        f = max(1, self._rate * 20 // 1000)
        need = max(1, int(min_run_ms // 20)) if min_run_ms > 0 else 1
        run = 0
        for i in range(0, len(x) - f + 1, f):
            if np.sqrt((x[i:i + f] ** 2).mean()) >= self.silence_rms:
                run += 1
                if run >= need:
                    return True
            else:
                run = 0
        return False

    def _track_pause(self, pcm: bytes) -> None:
        x = _pcm16_f32(pcm)
        if len(x) == 0:
            return
        ms = len(x) * 1000.0 / self._rate
        if np.sqrt((x ** 2).mean()) >= self.silence_rms:
            if self._spec is not None:
                promote = self._spec[0] == self._commit and self.spec_promote and (
                    self.prefix or self.spec_promote_speconly)
                if not promote and self.spec_resume_min_ms > 0:
                    self._resume_loud_ms += ms
                    if self._resume_loud_ms < self.spec_resume_min_ms:
                        self.spec_resume_held += 1  # tentative: keep the spec and the silence count
                        self._voiced_ms += ms
                        return
                if promote:
                    # Opt-in: the spec job ended on a real >= spec_ms gap, so keep it as a
                    # prefix commit at that gap instead of wasting it.
                    self._jobs.append(self._spec[2])
                    self._commit = self._spec[1]
                    self.prefix_commits += 1
                    self.spec_promoted += 1
                    if not self.prefix:
                        # spec-only: the next spec segment starts at the new commit and needs its
                        # own min voiced audio (prefix mode resets this in _maybe_commit).
                        self._voiced_ms = 0.0
                else:
                    self.spec_misses += 1  # speech resumed: the speculative result is stale
                    self._retire(self._spec[2], "resumed")
                self._spec = None
                self._resume_loud_ms = 0.0
            self._voiced = True
            self._voiced_ms += ms
            self._silent_ms, self._skip_noted = 0.0, False
            return
        self._resume_loud_ms = 0.0
        self._silent_ms += ms
        if (self.spec_ms is not None and self._voiced
                and self._voiced_ms >= self.min_prefix_voiced_ms
                and self._spec is None
                and self._silent_ms >= self.spec_ms):
            self._stale = [t for t in self._stale if not t.done()]
            if self._stale:
                # A stale spec thread still holds the CPU: a second one would contend with it
                # and with the prefix/tail jobs, so skip this launch (the pause commit or the
                # normal tail path still covers this range).
                if not self._skip_noted:  # count once per pause; retried each frame until free
                    self.spec_skipped += 1
                    self._skip_noted = True
                return self._maybe_commit() if self.prefix else None
            end = len(self._buf)
            seg = bytes(self._buf[self._commit:end])
            if self.trim_lead_silence and self._commit == 0 and seg:
                # Cycle 923: trim lead silence like the tail path does; the untrimmed spec segment
                # (pre-roll echo/ambient) misdecoded 4G turn 2 ("water like in Laidos") 4/4 runs.
                seg = self._trim_lead_silence(seg)
            spec_audio = to_16k(seg, self._rate)
            if self.spec_pad_ms > 0 and len(spec_audio):
                spec_audio = np.concatenate(
                    [spec_audio, np.zeros(int(16 * self.spec_pad_ms), dtype=spec_audio.dtype)])
            self._spec = (self._commit, end, asyncio.ensure_future(
                asyncio.to_thread(self._transcribe, spec_audio)))
        if self.prefix:  # spec-only mode never makes pause (prefix) commits
            self._maybe_commit()

    def _retire(self, job: asyncio.Task, why: str = "") -> None:
        if why:
            logger.debug(f"VS-STT spec retire why={why} busy={not job.done()}")
        """Drop a stale spec job: its result is ignored (and any error swallowed). The worker
        thread cannot be interrupted, so it is tracked until done to gate new launches."""
        self._stale = [t for t in self._stale if not t.done()]
        job.add_done_callback(lambda t: t.cancelled() or t.exception())
        if not job.done():
            self._stale.append(job)

    def _maybe_commit(self) -> None:
        if self._voiced and self._voiced_ms >= self.min_prefix_voiced_ms and self._silent_ms >= self.pause_ms:
            if self._spec is not None and self._spec[0] == self._commit:
                job = self._spec[2]  # same range, only silence after it: reuse
                self._spec = None
                self.spec_reused += 1
            else:
                seg = bytes(self._buf[self._commit:])
                job = asyncio.ensure_future(asyncio.to_thread(self._transcribe, to_16k(seg, self._rate)))
            self._commit = len(self._buf)
            self._voiced = False
            self._voiced_ms = 0.0
            self.prefix_commits += 1
            self._jobs.append(job)

    def reset(self) -> None:
        """Clear partial utterance audio, VAD speech tracking, and in-flight prefix/spec jobs.

        Used on WebSocket client disconnect so abandoned partial speech cannot fuse into a
        reconnecting client's first utterance or fire a phantom turn after idle timeout.
        Preserves static config and cumulative telemetry counters.
        """
        if self._spec is not None:
            self._retire(self._spec[2])
            self._spec = None
        for job in self._jobs:
            self._retire(job)
        self._jobs = []
        self._buf.clear()
        self._commit = 0
        self._silent_ms = 0.0
        self._voiced = False
        self._voiced_ms = 0.0
        self._stale = [t for t in self._stale if not t.done()]
        self._in_speech = False
        self._skip_noted = False
        self._turn_gen += 1

    async def cleanup(self):
        self.reset()
        await super().cleanup()

    def _cap_buffer(self) -> None:
        max_bytes = int(self._rate * 2 * self.max_buffer_s) & ~1
        if max_bytes <= 0 or len(self._buf) <= max_bytes:
            return
        drop = (len(self._buf) - max_bytes + 1) & ~1
        if drop <= 0:
            return
        del self._buf[:drop]
        self._commit = max(0, self._commit - drop)
        if self._spec is not None:
            s0, s1, job = self._spec
            if s0 < drop:
                self._retire(job, "cap_buffer")
                self._spec = None
            else:
                self._spec = (s0 - drop, max(s0 - drop, s1 - drop), job)
        self.buffer_trims += 1

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        meta = getattr(frame, "metadata", None)
        if isinstance(frame, (CancelFrame, EndFrame)) or (
            isinstance(frame, InterruptionFrame)
            and isinstance(meta, Mapping)
            and meta.get("source") in ("disconnect", "mode_switch")
        ):
            self.reset()
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, (VADUserStartedSpeakingFrame, UserStartedSpeakingFrame)):
            self._vad_seen = True
            self._in_speech = True
            self._turn_gen += 1
            if self._spec is not None or self._jobs or self._commit > 0:
                if self._spec is not None:
                    self._retire(self._spec[2], f"user_started:{type(frame).__name__}")
                    self._spec = None
                for job in self._jobs:
                    self._retire(job)
                self._jobs = []
                if self._commit > 0:
                    del self._buf[:self._commit]
                    self._commit = 0
                self._silent_ms = 0.0
                self._voiced = False
                self._voiced_ms = 0.0
                self._skip_noted = False
            if self.trim_lead_silence and self._commit == 0 and not self._jobs and self._buf:
                raw = bytes(self._buf)
                trimmed = self._trim_lead_silence(raw, preroll_ms=500.0)
                if len(trimmed) < len(raw):
                    self.lead_trimmed_ms += (len(raw) - len(trimmed)) / (2 * self._rate) * 1000.0
                    self._buf = bytearray(trimmed)
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, InputAudioRawFrame):
            rate_i = _valid_sample_rate(getattr(frame, "sample_rate", None))
            if rate_i is not None:
                if rate_i != self._rate and (self._buf or self._jobs or self._spec is not None):
                    if self._spec is not None:
                        self._retire(self._spec[2])
                        self._spec = None
                    for job in self._jobs:
                        self._retire(job)
                    self._jobs = []
                    self._buf.clear()
                    self._commit = 0
                    self._silent_ms = 0.0
                    self._voiced = False
                    self._voiced_ms = 0.0
                    self._skip_noted = False
                self._rate = rate_i
            audio_bytes = _pcm16_bytes(getattr(frame, "audio", None))
            if not audio_bytes:
                return
            max_bytes = int(self._rate * 2 * self.max_buffer_s) & ~1
            if max_bytes > 0 and len(audio_bytes) > max_bytes:
                audio_bytes = audio_bytes[-max_bytes:]
                self.buffer_trims += 1
            self._buf.extend(audio_bytes)
            self._cap_buffer()
            # Cycle 921: the speculative tail also runs without prefix commits (spec-only mode).
            if (self.prefix or self.spec_ms is not None) and (not self._vad_seen or self._in_speech):
                self._track_pause(audio_bytes)
            elif self.trim_lead_silence and self._commit == 0 and not self._jobs:
                if self._vad_seen and not self._in_speech:
                    # Between VAD turns (e.g. bot playback / ambient bursts), keep a bounded
                    # rolling 1 s pre-roll so old ambient transients never accumulate into the next turn.
                    keep_bytes = self._rate * 2
                    if len(self._buf) > keep_bytes * 2:
                        raw = bytes(self._buf)
                        self.lead_trimmed_ms += (len(raw) - keep_bytes) / (2 * self._rate) * 1000.0
                        self._buf = bytearray(raw[-keep_bytes:])
                else:
                    # Bound long idle/bot-playback silence so _buf never grows unboundedly
                    max_idle_bytes = self._rate * 2 * 10
                    if len(self._buf) > max_idle_bytes:
                        raw = bytes(self._buf)
                        trimmed = self._trim_lead_silence(raw, preroll_ms=1000.0)
                        if len(trimmed) < len(raw):
                            self.lead_trimmed_ms += (len(raw) - len(trimmed)) / (2 * self._rate) * 1000.0
                            self._buf = bytearray(trimmed)
                        else:
                            # Entire >10 s buffer is below threshold: keep trailing 1 s
                            keep_bytes = self._rate * 2
                            self.lead_trimmed_ms += (len(raw) - keep_bytes) / (2 * self._rate) * 1000.0
                            self._buf = bytearray(raw[-keep_bytes:])
            return  # audio is consumed here; downstream gets text
        if isinstance(frame, (VADUserStoppedSpeakingFrame, UserStoppedSpeakingFrame)):
            self._vad_seen = True
            self._in_speech = False
            if isinstance(meta, Mapping) and meta.get("vs_echo_turn") is True:
                # cycle 874: AcousticBargeIn held this segment as echo (VS_ACOUSTIC_DROP_ECHO_TURN); discard it whole.
                if self._spec is not None:
                    self._retire(self._spec[2])
                    self._spec = None
                for job in self._jobs:
                    self._retire(job)
                self._jobs = []
                self._buf.clear()
                self._commit, self._silent_ms, self._voiced, self._voiced_ms = 0, 0.0, False, 0.0
                self.echo_turns_discarded = getattr(self, "echo_turns_discarded", 0) + 1
                logger.debug(f"VS-STT echo turn discarded n={self.echo_turns_discarded}")
                await self.push_frame(frame, direction)
                return
            if self._buf or self._jobs or self._spec is not None:
                gen = self._turn_gen
                t0 = time.perf_counter()
                tail = bytes(self._buf[self._commit:])
                spec = self._spec if (self._spec is not None and self._spec[0] == self._commit
                                      and not self._has_speech(bytes(self._buf[self._spec[1]:]),
                                                                self.spec_tail_min_voiced_ms)) else None
                if self._spec is not None and spec is None:
                    self._retire(self._spec[2], "turn_end_remainder" if self._spec[0] == self._commit else "turn_end_range")
                self._spec = None
                jobs, self._jobs = self._jobs, []
                self._stale = [t_ for t_ in self._stale if not t_.done()]
                stale_busy = len(self._stale)
                if stale_busy:
                    self.spec_turn_stale_busy += 1
                self._buf.clear()
                self._commit, self._silent_ms, self._voiced, self._voiced_ms = 0, 0.0, False, 0.0
                parts: list[str] = []
                if jobs:
                    raw_parts = await asyncio.gather(*jobs, return_exceptions=True)
                    for item in raw_parts:
                        if isinstance(item, BaseException):
                            if isinstance(item, asyncio.CancelledError):
                                continue
                            self.errors += 1
                        elif isinstance(item, str) and item:
                            parts.append(item)
                if self._turn_gen != gen:
                    if spec is not None:
                        self._retire(spec[2])
                    self.superseded_turns += 1
                    return
                t1 = time.perf_counter()
                tail_full = len(tail)
                if self.trim_tail and jobs and tail:
                    tail = tail[self._lead_silence_bytes(tail):]
                elif self.trim_lead_silence and tail:
                    trimmed = self._trim_lead_silence(tail)
                    if len(trimmed) < len(tail):
                        self.lead_trimmed_ms += (len(tail) - len(trimmed)) / (2 * self._rate) * 1000.0
                        tail = trimmed
                used_spec = False
                if spec is not None:
                    try:
                        spec_res = await spec[2]
                        if isinstance(spec_res, str) and spec_res:
                            parts.append(spec_res)
                        used_spec = True
                        self.spec_hits += 1
                        logger.debug(f"VS-STT spec hit#{self.spec_hits} misses={self.spec_misses} skipped={self.spec_skipped}")
                    except asyncio.CancelledError:
                        pass
                    except Exception as e:
                        self.errors += 1
                        logger.warning(f"VS-STT turn decode error: {e!r}")
                elif tail and (not jobs or self._has_speech(tail)):
                    try:
                        tail_res = await asyncio.to_thread(self._transcribe, to_16k(tail, self._rate))
                        if isinstance(tail_res, str) and tail_res:
                            parts.append(tail_res)
                    except asyncio.CancelledError:
                        pass
                    except Exception as e:
                        self.errors += 1
                        logger.warning(f"VS-STT turn decode error: {e!r}")
                t2 = time.perf_counter()
                self.last_split = {"prefix_jobs": len(jobs), "prefix_wait_ms": round(max(0.0, (t1 - t0) * 1000.0), 1),
                                   "tail_stt_ms": round(max(0.0, (t2 - t1) * 1000.0), 1),
                                   "tail_audio_ms": round(tail_full / (2 * self._rate) * 1000.0, 1),
                                   "tail_audio_used_ms": round(len(tail) / (2 * self._rate) * 1000.0, 1),
                                   "spec_used": used_spec}
                if self._turn_gen != gen:
                    # User already resumed speaking (VADUserStartedSpeakingFrame) or disconnected
                    # while this turn's STT was still in-flight: drop both the stale transcript and
                    # the stale VADUserStoppedSpeakingFrame so Turn 2 is never corrupted or talked over.
                    self.superseded_turns += 1
                    return
                text = join_parts([p for p in parts if p])
                if len(text) > _MAX_TEXT_CHARS:
                    text = text[:_MAX_TEXT_CHARS].rstrip()
                if not text:
                    self.empty_turns = getattr(self, "empty_turns", 0) + 1
                    logger.warning(f"VS-STT turn produced no text (parts={len(parts)} prefix_jobs={len(jobs)} "
                                   f"spec_used={used_spec} tail_ms={self.last_split['tail_audio_used_ms']} errors={self.errors})")
                if text:
                    ts = datetime.now(timezone.utc).isoformat()
                    tf = TranscriptionFrame(text=text, user_id=self.user_id, timestamp=ts)
                    # Stamp the triggering VADUserStoppedSpeakingFrame id so downstream LocalLLM/PiperTTS
                    # can reject this transcript if a newer VADUserStartedSpeakingFrame arrived while STT
                    # was still running in a worker thread (tf.id itself is allocated after to_thread returns).
                    src_id = _valid_cut_id(getattr(frame, "id", None))
                    if src_id is not None:
                        tf.metadata[TURN_SRC_KEY] = src_id
                    await self.push_frame(tf, direction)
                    self.last_latency_ms = max(0.0, (time.perf_counter() - t0) * 1000.0)
                    self.transcripts.append(text)
                    # Cycle 819: log each pushed turn so a phantom turn (e.g. on a 3G echo tail) shows its text.
                    logger.debug(f"VS-STT turn text={text[:80]!r} stt_ms={self.last_latency_ms:.0f} "
                                 f"spec_used={used_spec} prefix_jobs={len(jobs)} stale_busy={stale_busy}")
        await self.push_frame(frame, direction)
