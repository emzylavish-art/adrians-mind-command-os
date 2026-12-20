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
import os

from loop_profile import setting
import threading
import time
from pathlib import Path

from pipecat.frames.frames import (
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
SYSTEM = "You are a helpful voice assistant. Reply in one or two short spoken sentences."
_CACHE: dict = {}
_CACHE_LOCK = threading.Lock()
_MODEL_LOCKS: dict[str, threading.Lock] = {}


def model_available(path: Path = MODEL) -> bool:
    return path.is_file()


def _lock_for(path: Path = MODEL) -> threading.Lock:
    key = str(path)
    with _CACHE_LOCK:
        lock = _MODEL_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _MODEL_LOCKS[key] = lock
        return lock


def load_llm(path: Path = MODEL):
    key = str(path)
    with _CACHE_LOCK:
        if key not in _CACHE:
            from llama_cpp import Llama

            _CACHE[key] = Llama(model_path=key, n_ctx=512, n_threads=4, verbose=False)
        if key not in _MODEL_LOCKS:
            _MODEL_LOCKS[key] = threading.Lock()
        return _CACHE[key]


def normalize_end(text: str) -> str:
    """Strip a trailing '.' or '!' (keep '?'): probe-results/llm_punctuation.json shows the end
    mark alone flips the Qwen2.5-0.5B reply, and Whisper's end mark differs by how the audio
    was split, so this makes the reply independent of the split."""
    return text.rstrip().rstrip(".!…").rstrip()


def _clause_done(text: str) -> bool:
    s = text.rstrip()
    return bool(s) and (s[-1] in ".,!?;:" or len(s.split()) >= CLAUSE_WORDS)


class LocalLLM(FrameProcessor):
    def __init__(self, model_path: Path | None = None, max_tokens: int = 48, cold: bool = False, **kwargs):
        """cold=True clears llama.cpp's KV/prompt cache before each reply (probe use: measures
        without reuse of an earlier identical prompt)."""
        super().__init__(**kwargs)
        self.cold = cold
        self.model_path = Path(model_path or os.environ.get("VS_LLM_GGUF", MODEL))
        self.max_tokens = max_tokens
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
        self._stop: threading.Event | None = None

    def reset(self) -> None:
        """Immediately stop any in-flight generation on disconnect while preserving telemetry."""
        if self._stop is not None:
            self._stop.set()
            self._stop = None
        self._gen += 1

    def _reply(self, text: str, src_id: int) -> TextFrame:
        f = TextFrame(text=PREFIX + text)
        f.metadata[TURN_SRC_KEY] = src_id
        return f

    async def _generate(self, user_text: str, src_id: int, gen: int, direction: FrameDirection, stop: threading.Event):
        t0 = time.perf_counter()
        loop = asyncio.get_running_loop()
        q: asyncio.Queue = asyncio.Queue()

        def worker():
            try:
                # Serialize access to the shared cached Llama C++ context: overlapping
                # barge-in/next-turn or back-to-back session threads otherwise race on
                # the mutable KV cache (causing SIGABRT or silent empty replies).
                with _lock_for(self.model_path):
                    if stop.is_set():
                        return
                    llm = load_llm(self.model_path)
                    if self.cold:
                        llm.reset()
                        llm.set_cache(None)
                    msgs = [{"role": "system", "content": SYSTEM}, {"role": "user", "content": user_text}]
                    for ch in llm.create_chat_completion(messages=msgs, max_tokens=self.max_tokens, stream=True, temperature=0):
                        if stop.is_set():
                            break
                        d = ch["choices"][0]["delta"].get("content")
                        if d:
                            loop.call_soon_threadsafe(q.put_nowait, d)
            except Exception:
                self.errors += 1
            finally:
                loop.call_soon_threadsafe(q.put_nowait, None)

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
                    self.ttft_ms.append((time.perf_counter() - t0) * 1000.0)
                    first_tok = False
                buf += tok
                full += tok
                if first_clause and _clause_done(buf):
                    self.first_clause_ms.append((time.perf_counter() - t0) * 1000.0)
                    await self.push_frame(self._reply(buf.strip(), src_id), direction)
                    buf, first_clause = "", False
            if buf.strip() and gen == self._gen:
                await self.push_frame(self._reply(buf.strip(), src_id), direction)
            self.replies.append(full.strip())
        finally:
            if self._stop is stop:
                self._stop = None

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, InterruptionFrame):
            if self._stop is not None:
                self._stop.set()
                self._stop = None
            self._gen += 1
            self.cut_below_id = max(self.cut_below_id, frame.id)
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
                self.vad_cancelled += 1
            self.cut_below_id = max(self.cut_below_id, frame.id)
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, InterimTranscriptionFrame):
            await self.push_frame(frame, direction)
            return
        if isinstance(frame, TranscriptionFrame):
            await self.push_frame(frame, direction)
            src_id = (getattr(frame, "metadata", None) or {}).get(TURN_SRC_KEY)
            turn_id = src_id if isinstance(src_id, int) else frame.id
            if turn_id < self.cut_below_id:
                self.stale_transcripts_dropped += 1
                return
            if frame.text.strip():
                if self._stop is not None:
                    self._stop.set()
                self._gen += 1
                stop = threading.Event()
                self._stop = stop
                text = normalize_end(frame.text) if setting("VS_LLM_STRIP_END") == "1" else frame.text
                task = asyncio.create_task(self._generate(text, turn_id, self._gen, direction, stop))
                self._task = task
                self._tasks.add(task)
                task.add_done_callback(self._tasks.discard)
            return
        await self.push_frame(frame, direction)

    async def cleanup(self):
        self.reset()
        tasks = list(self._tasks)
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        await super().cleanup()
