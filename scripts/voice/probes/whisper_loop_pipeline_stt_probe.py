#!/usr/bin/env python3
"""whisper_loop pipeline STT probe: real faster-whisper inside the running pipecat pipeline.

Feeds fixtures/audio/probe_clip_24k.pcm (real recorded speech) as 20 ms InputAudioRawFrames
through FasterWhisperSTT -> StubLLM -> StubTTS (run_test, in-process), then a
VADUserStoppedSpeakingFrame, and times end-of-speech frame -> TranscriptionFrame pushed.
Frames are sent unpaced (faster than real time), so this is STT compute plus pipeline
overhead after end of speech, not a live mic measurement. Model preloaded; 1 warm-up run.
Run with server/pipecat/.venv/bin/python.
"""

from __future__ import annotations

import asyncio
import math
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
from _common import fail, ok, skip  # noqa: E402

PROBE = "whisper_loop_pipeline_stt"
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
for d in ("server/speak_state", "server/whisper_loop"):
    sys.path.insert(0, os.path.join(ROOT, d))
CLIP = os.path.join(ROOT, "fixtures", "audio", "probe_clip_24k.pcm")


def _has_control_chars(s: str) -> bool:
    return any(ord(c) < 0x20 or ord(c) == 0x7F for c in s)


def _validate_path(raw: object, name: str = "path") -> str:
    if not isinstance(raw, (str, os.PathLike)):
        raise ValueError(f"{name} must be a path or str, got {type(raw).__name__}")
    raw_s = os.fspath(raw)
    if not isinstance(raw_s, str) or not raw_s.strip() or _has_control_chars(raw_s):
        raise ValueError(f"{name} must be a non-empty str path without ASCII control characters")
    return raw_s


def _parse_runs(raw: str | None, default: int = 5) -> int:
    if isinstance(default, bool) or not isinstance(default, int) or default < 1 or default > sys.maxsize:
        raise ValueError(f"default runs must be a positive integer <= {sys.maxsize}, got {default!r}")
    if raw is None:
        return default
    if isinstance(raw, bool):
        raise ValueError(f"runs must be a positive integer, got {raw!r}")
    if isinstance(raw, str):
        if _has_control_chars(raw):
            raise ValueError(f"runs must not contain ASCII control characters, got {raw!r}")
        raw = raw.strip()
        if not raw:
            raise ValueError("runs must be a positive integer, got empty string")
    elif not isinstance(raw, int):
        raise ValueError(f"runs must be a positive integer, got {raw!r}")
    val = int(raw)
    if val < 1 or val > sys.maxsize:
        raise ValueError(f"runs must be a positive integer <= {sys.maxsize}, got {raw!r}")
    return val


def _load_pcm16(path: str | os.PathLike[str]) -> bytes:
    p = _validate_path(path, "path")
    with open(p, "rb") as f:
        raw = f.read()
    if len(raw) % 2:
        raw = raw[:-1]
    if len(raw) < 2:
        raise ValueError(f"PCM clip is empty: {p}")
    return raw


def main() -> int:
    try:
        from pipecat.frames.frames import InputAudioRawFrame, VADUserStoppedSpeakingFrame
        from pipecat.pipeline.pipeline import Pipeline
        from pipecat.tests.utils import run_test

        from loop import StubLLM, StubTTS
        from whisper_stt import FasterWhisperSTT, load_model
    except Exception as e:
        return skip(PROBE, f"pipecat or faster-whisper not importable ({e!r})")
    if not os.path.isfile(CLIP):
        return skip(PROBE, "probe clip missing; run scripts/voice/make_probe_clip.sh")
    try:
        runs = _parse_runs(os.environ.get("VS_WHISPER_RUNS"), default=5)
        pcm = _load_pcm16(CLIP)
    except Exception as e:
        return fail(PROBE, f"{type(e).__name__}: {e}")
    step = 24000 * 2 * 20 // 1000
    try:
        load_model()
        lat, texts = [], []
        for i in range(runs + 1):
            frames = [InputAudioRawFrame(audio=pcm[j:j + step], sample_rate=24000, num_channels=1)
                      for j in range(0, len(pcm), step)] + [VADUserStoppedSpeakingFrame()]
            stt = FasterWhisperSTT()

            async def _run_one():
                try:
                    await run_test(Pipeline([stt, StubLLM(), StubTTS()]), frames_to_send=frames)
                finally:
                    pending_jobs: list[asyncio.Future] = []
                    for job in list(getattr(stt, "_jobs", ())) + list(getattr(stt, "_stale", ())):
                        if isinstance(job, asyncio.Future):
                            if not job.done():
                                job.cancel()
                            pending_jobs.append(job)
                    spec = getattr(stt, "_spec", None)
                    if spec and len(spec) >= 3 and isinstance(spec[2], asyncio.Future):
                        if not spec[2].done():
                            spec[2].cancel()
                        pending_jobs.append(spec[2])
                    if pending_jobs:
                        await asyncio.gather(*pending_jobs, return_exceptions=True)

            asyncio.run(_run_one())
            if i and stt.last_latency_ms is not None and isinstance(stt.last_latency_ms, (int, float)) and not isinstance(stt.last_latency_ms, bool):
                try:
                    fx = float(stt.last_latency_ms)
                except OverflowError:
                    fx = math.nan
                if math.isfinite(fx):
                    lat.append(max(0.0, fx))
                    texts.append((stt.transcripts or [""])[-1])
    except Exception as e:
        return fail(PROBE, f"{type(e).__name__}: {e}")
    if len(lat) != runs:
        return fail(PROBE, f"no transcript produced in some run ({len(lat)}/{runs} completed)")
    lat.sort()
    return ok(PROBE, {
        "end_of_speech_to_transcript_ms_p50": round(lat[len(lat) // 2], 1),
        "end_of_speech_to_transcript_ms_max": round(lat[-1], 1),
    }, {
        "kind": "MEASURED LOCAL (real faster-whisper tiny.en int8 CPU in running stub pipeline, recorded clip, no network)",
        "runs": len(lat), "warmup_runs": 1, "frames_per_run": len(range(0, len(pcm), step)),
        "transcript": texts[-1], "transcripts_identical": len(set(texts)) == 1,
        "note": "Unpaced frames; STT plus pipeline overhead after end of speech. LLM and TTS are stubs. Box shared with other agents.",
    })


if __name__ == "__main__":
    raise SystemExit(main())
