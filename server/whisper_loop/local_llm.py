"""Real local LLM for whisper_loop: llama.cpp (CPU) streaming, first clause straight to TTS.

Optional: used only when llama-cpp-python imports and the GGUF file exists (see loop.make_llm).
On each final TranscriptionFrame it streams a short reply in a background task and pushes
the first clause as soon as it is complete (punctuation or CLAUSE_WORDS words), then the
rest, each as a reply TextFrame tagged with the transcript id (cancel-by-turn, same rule as
StubLLM). An InterruptionFrame stops generation at the next token and drops stale replies.
ttft_ms = transcript received -> first token; first_clause_ms = transcript -> first clause pushed.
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

from loop_profile import setting, stage_mark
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
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor

MODEL = Path(__file__).resolve().parents[2] / ".models" / "llm" / "qwen2.5-0.5b-instruct-q4_k_m.gguf"
TURN_SRC_KEY = "vs_turn_src_id"
PREFIX = "[whisper-llm] "
CLAUSE_WORDS = 6


DEFAULT_FIRST_CLAUSE_WORDS = 3  # cycle 892 default (was CLAUSE_WORDS=6)


def _first_clause_words() -> int:
    """Cycle 885 (opt-in VS_LLM_FIRST_CLAUSE_WORDS=2..6): word count that releases the first clause to TTS.
    c885 tail analysis (c880+c882, 190 turns): first_tok -> first_clause p50 221 ms / max 403 ms, corr 0.85 with v2v;
    the slowest turns are unpunctuated 6-word openers. Default (unset/invalid) keeps CLAUSE_WORDS."""
    import os

    raw = os.environ.get("VS_LLM_FIRST_CLAUSE_WORDS", "").strip()
    try:
        v = int(raw)
    except ValueError:
        return DEFAULT_FIRST_CLAUSE_WORDS
    return v if 2 <= v <= CLAUSE_WORDS else DEFAULT_FIRST_CLAUSE_WORDS


FIRST_CLAUSE_WORDS = _first_clause_words()
DEFAULT_MAX_PROMPT_CHARS = 1200
_MAX_TEXT_CHARS = 32_768
SYSTEM = "You are a helpful voice assistant. Reply in one or two short spoken sentences."
_CACHE: dict = {}
_CACHE_LOCK = threading.Lock()
_MODEL_LOCKS: dict[str, threading.Lock] = {}


_MAX_PATH_CHARS = 4096


def _validate_path_str(raw: str, label: str) -> Path:
    if len(raw) > _MAX_PATH_CHARS:
        raise ValueError(f"{label} exceeds {_MAX_PATH_CHARS} characters (len={len(raw)})")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in raw):
        raise ValueError(f"{label} contains ASCII control characters: {raw!r}")
    return Path(raw)


def _resolve_model_path(model_path: Path | str | None = None) -> Path:
    if isinstance(model_path, (bytes, bytearray, memoryview)):
        raise ValueError("model_path must be a Path or str, not bytes")
    if isinstance(model_path, Path):
        return _validate_path_str(str(model_path), "model_path")
    if isinstance(model_path, str) and model_path.strip():
        return _validate_path_str(model_path.strip(), "model_path")
    env_path = (os.environ.get("VS_LLM_GGUF") or "").strip()
    return _validate_path_str(env_path, "VS_LLM_GGUF") if env_path else MODEL


def model_available(path: Path | str | None = None) -> bool:
    try:
        return _resolve_model_path(path).is_file()
    except (ValueError, OSError):
        return False


def llm_threads() -> int:
    """llama.cpp threads: VS_LLM_THREADS (1..64) if set, else 4 (the previous fixed value).
    Cycle 821: lets two pipelines on one box avoid oversubscribing the CPU."""
    v = (setting("VS_LLM_THREADS") or "").strip()
    if v.isascii() and v.isdigit() and 0 < int(v) <= 64:
        return int(v)
    return 4


def _lock_for(path: Path = MODEL) -> threading.Lock:
    key = str(path)
    with _CACHE_LOCK:
        lock = _MODEL_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _MODEL_LOCKS[key] = lock
        return lock


def load_llm(path: Path | str | None = None):
    resolved = _resolve_model_path(path)
    key = str(resolved)
    with _CACHE_LOCK:
        if key not in _CACHE:
            from llama_cpp import Llama

            _CACHE[key] = Llama(model_path=key, n_ctx=512, n_threads=llm_threads(), verbose=False)
        if key not in _MODEL_LOCKS:
            _MODEL_LOCKS[key] = threading.Lock()
        return _CACHE[key]


def normalize_end(text: str) -> str:
    """Strip a trailing '.' or '!' (keep '?'): probe-results/llm_punctuation.json shows the end
    mark alone flips the Qwen2.5-0.5B reply, and Whisper's end mark differs by how the audio
    was split, so this makes the reply independent of the split."""
    return text.rstrip().rstrip(".!…").rstrip()


def _clause_done(text: str, words: int | None = None) -> bool:
    w = FIRST_CLAUSE_WORDS if words is None else words
    s = text.rstrip()
    return bool(s) and (s[-1] in ".,!?;:" or len(s.split(None, w)) >= w)


# cycle 892: default on; VS_LLM_STREAM_CLAUSES=0 restores the old end-of-generation remainder
STREAM_CLAUSES = __import__("os").environ.get("VS_LLM_STREAM_CLAUSES", "1").strip() != "0"


def _release_cut(buf: str, words: int) -> int | None:
    """Cycle 886 (opt-in VS_LLM_STREAM_CLAUSES=1): where to cut buf for TTS, or None.
    Punctuation releases everything; otherwise release only COMPLETE words: once word words+1 has
    started (it may be a partial token such as ' gener'), cut before it and keep it buffered."""
    st = buf.rstrip()
    if not st:
        return None
    if st[-1] in ".,!?;:":
        return len(buf)
    parts = buf.split()
    if buf[-1].isspace() and len(parts) >= words:
        return len(buf)
    if len(parts) >= words + 1:
        return len(st) - len(parts[-1])
    return None


def _valid_cut_id(val: object) -> int | None:
    if isinstance(val, bool):
        return None
    if isinstance(val, int):
        return val if 0 <= val <= sys.maxsize else None
    if isinstance(val, float) and math.isfinite(val):
        iv = int(val)
        return iv if 0 <= iv <= sys.maxsize else None
    return None


def _meta_dict(frame: object) -> Mapping:
    meta = getattr(frame, "metadata", None)
    return meta if isinstance(meta, Mapping) else {}


class LocalLLM(FrameProcessor):
    def __init__(
        self,
        model_path: Path | str | None = None,
        max_tokens: int = 48,
        cold: bool = False,
        max_prompt_chars: int = DEFAULT_MAX_PROMPT_CHARS,
        **kwargs,
    ):
        """cold=True clears llama.cpp's KV/prompt cache before each reply (probe use: measures
        without reuse of an earlier identical prompt)."""
        super().__init__(**kwargs)
        if isinstance(max_tokens, bool) or not isinstance(max_tokens, int) or max_tokens < 1:
            raise ValueError(f"max_tokens must be a positive int, got {max_tokens!r}")
        if (
            isinstance(max_prompt_chars, bool)
            or not isinstance(max_prompt_chars, int)
            or max_prompt_chars < 1
        ):
            raise ValueError(f"max_prompt_chars must be a positive int, got {max_prompt_chars!r}")
        self.cold = bool(cold)
        self.model_path = _resolve_model_path(model_path)
        self.max_tokens = max_tokens
        self.max_prompt_chars = max_prompt_chars
        self.cut_below_id = 0
        self._gen = 0
        self.ttft_ms: list[float] = []
        self.first_clause_ms: list[float] = []
        self.replies: list[str] = []
        self.interrupted_replies: list[str] = []  # text generated before a barge-in cut the reply
        self.cancelled = 0
        self.vad_cancelled = 0
        self.stale_transcripts_dropped = 0
        self.errors = 0
        self._task: asyncio.Task | None = None
        self._tasks: set[asyncio.Task] = set()
        self._queues: set[asyncio.Queue] = set()
        self._stop: threading.Event | None = None

    def _wake_queues(self) -> None:
        for q in tuple(self._queues):
            try:
                q.put_nowait(None)
            except Exception:
                pass

    def reset(self, cut_below_id: int = 0) -> None:
        """Immediately stop any in-flight generation on disconnect while preserving telemetry."""
        if self._stop is not None:
            self._stop.set()
            self._stop = None
        self._gen += 1
        self._wake_queues()
        cid = _valid_cut_id(cut_below_id)
        if cid is not None and cid > self.cut_below_id:
            self.cut_below_id = cid

    def _reply(self, text: str, src_id: int) -> TextFrame:
        if len(text) > _MAX_TEXT_CHARS:
            text = text[:_MAX_TEXT_CHARS]
        f = TextFrame(text=PREFIX + text)
        f.metadata[TURN_SRC_KEY] = src_id
        return f

    async def _generate(self, user_text: str, src_id: int, gen: int, direction: FrameDirection, stop: threading.Event):
        t0 = time.perf_counter()
        stage_mark("llm_start", src_id)
        loop = asyncio.get_running_loop()
        q: asyncio.Queue = asyncio.Queue()
        self._queues.add(q)

        def _put(item) -> None:
            try:
                loop.call_soon_threadsafe(q.put_nowait, item)
            except RuntimeError:
                # Event loop already closed during teardown; drop cleanly.
                pass

        def worker():
            try:
                # Serialize access to the shared cached Llama C++ context: overlapping
                # barge-in/next-turn or back-to-back session threads otherwise race on
                # the mutable KV cache (causing SIGABRT or silent empty replies).
                with _lock_for(self.model_path):
                    # Cycle 822: lock-acquired mark splits llm_start -> llm_first_tok into lock wait vs eval
                    # (shared_box runs showed 9.2-10.0 s llm_start -> first token stalls on t2).
                    stage_mark("llm_lock", src_id)
                    if stop.is_set():
                        return
                    llm = load_llm(self.model_path)
                    if self.cold:
                        llm.reset()
                        llm.set_cache(None)
                    msgs = [{"role": "system", "content": SYSTEM}, {"role": "user", "content": user_text}]
                    stream = llm.create_chat_completion(messages=msgs, max_tokens=self.max_tokens, stream=True, temperature=0)
                    try:
                        for ch in stream:
                            if stop.is_set():
                                break
                            choices = ch.get("choices") if isinstance(ch, Mapping) else None
                            delta = (
                                choices[0].get("delta")
                                if isinstance(choices, (list, tuple)) and choices and isinstance(choices[0], Mapping)
                                else None
                            )
                            d = delta.get("content") if isinstance(delta, Mapping) else None
                            if isinstance(d, str) and d:
                                _put(d)
                    finally:
                        close = getattr(stream, "close", None)
                        if callable(close):
                            try:
                                close()
                            except Exception:
                                self.errors += 1
            except Exception:
                self.errors += 1
            finally:
                _put(None)

        threading.Thread(target=worker, daemon=True).start()
        buf, full, first_tok, first_clause = "", "", True, True
        try:
            while True:
                tok = await q.get()
                if gen != self._gen:
                    stop.set()
                    self.cancelled += 1
                    self.interrupted_replies.append(full.strip())
                    return
                if tok is None:
                    break
                if first_tok:
                    stage_mark("llm_first_tok", src_id)
                    self.ttft_ms.append(max(0.0, (time.perf_counter() - t0) * 1000.0))
                    first_tok = False
                rem = _MAX_TEXT_CHARS - len(full)
                if rem <= 0:
                    stop.set()
                    break
                if len(tok) > rem:
                    tok = tok[:rem]
                    stop.set()
                buf += tok
                full += tok
                if STREAM_CLAUSES:
                    # Cycle 886: c885 showed FIRST_CLAUSE_WORDS=3 alone leaves a silent gap after the short first
                    # chunk (the rest only went out at end of generation): stream every later clause as it completes.
                    cut = _release_cut(buf, FIRST_CLAUSE_WORDS if first_clause else 2 * CLAUSE_WORDS)
                    if cut and buf[:cut].strip():
                        if first_clause:
                            stage_mark("llm_first_clause", src_id)
                            self.first_clause_ms.append(max(0.0, (time.perf_counter() - t0) * 1000.0))
                            first_clause = False
                        await self.push_frame(self._reply(buf[:cut].strip(), src_id), direction)
                        buf = buf[cut:]
                elif first_clause and _clause_done(buf):
                    stage_mark("llm_first_clause", src_id)
                    self.first_clause_ms.append(max(0.0, (time.perf_counter() - t0) * 1000.0))
                    await self.push_frame(self._reply(buf.strip(), src_id), direction)
                    buf, first_clause = "", False
            if gen != self._gen:
                stop.set()
                self.cancelled += 1
                self.interrupted_replies.append(full.strip())
                return
            if buf.strip():
                if first_clause:
                    stage_mark("llm_first_clause", src_id)
                    self.first_clause_ms.append(max(0.0, (time.perf_counter() - t0) * 1000.0))
                    first_clause = False
                await self.push_frame(self._reply(buf.strip(), src_id), direction)
            if gen == self._gen and full.strip():
                self.replies.append(full.strip())
        finally:
            self._queues.discard(q)
            stop.set()
            if self._stop is stop:
                self._stop = None

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, (CancelFrame, EndFrame)):
            fid = _valid_cut_id(getattr(frame, "id", None))
            self.reset(fid or 0)
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, InterruptionFrame):
            if self._stop is not None:
                self._stop.set()
                self._stop = None
            self._gen += 1
            self._wake_queues()
            fid = _valid_cut_id(getattr(frame, "id", None))
            if fid is not None and fid > self.cut_below_id:
                self.cut_below_id = fid
            await self.push_frame(frame, direction)
            return
        if (
            isinstance(frame, (VADUserStartedSpeakingFrame, UserStartedSpeakingFrame))
            and direction == FrameDirection.DOWNSTREAM
        ):
            if self._stop is not None and not self._stop.is_set():
                self._stop.set()
                self._stop = None
                self._gen += 1
                self._wake_queues()
                self.vad_cancelled += 1
            fid = _valid_cut_id(getattr(frame, "id", None))
            if fid is not None and fid > self.cut_below_id:
                self.cut_below_id = fid
            await self.push_frame(frame, direction)
            return
        if direction != FrameDirection.DOWNSTREAM:
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, InterimTranscriptionFrame):
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, TranscriptionFrame):
            await self.push_frame(frame, direction)
            src_id = _valid_cut_id(_meta_dict(frame).get(TURN_SRC_KEY))
            fid = _valid_cut_id(getattr(frame, "id", None))
            turn_id = src_id if src_id is not None else (fid if fid is not None else 0)
            if turn_id < self.cut_below_id:
                self.stale_transcripts_dropped += 1
                return
            raw_text = frame.text if isinstance(frame.text, str) else ""
            if len(raw_text) > _MAX_TEXT_CHARS:
                raw_text = raw_text[:_MAX_TEXT_CHARS]
            text = normalize_end(raw_text) if setting("VS_LLM_STRIP_END").strip() == "1" else raw_text
            text = text.strip()
            if text:
                if len(text) > self.max_prompt_chars:
                    text = text[: self.max_prompt_chars].rstrip()
                if self._stop is not None:
                    self._stop.set()
                self._gen += 1
                self._wake_queues()
                stop = threading.Event()
                self._stop = stop
                task = asyncio.create_task(self._generate(text, turn_id, self._gen, direction, stop))
                self._task = task
                self._tasks.add(task)
                task.add_done_callback(self._tasks.discard)
            return
        await self.push_frame(frame, direction)

    async def cleanup(self):
        self.reset()
        self._task = None
        tasks = list(self._tasks)
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        await super().cleanup()
