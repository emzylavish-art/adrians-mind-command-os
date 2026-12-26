#!/usr/bin/env python3
"""whisper_loop STT end-of-speech latency: full-buffer vs prefix commit (no key, no network).

FasterWhisperSTT (tiny.en, int8, CPU) fed fixtures/audio/probe_clip_24k.pcm as 20 ms frames
PACED at real time (20 ms sleep per frame, standing in for a live mic), then
VADUserStoppedSpeakingFrame. Measures stop frame -> TranscriptionFrame pushed, with
prefix=False (whole utterance transcribed at end of speech) and prefix=True (audio up to each
mid-utterance pause >= 300 ms transcribed in the background while speech continues; only the
tail is left at end of speech). Model preloaded, 1 warm-up run per mode.
Run with server/pipecat/.venv/bin/python.
"""
from __future__ import annotations

import math
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
from _common import fail, ok, skip  # noqa: E402

PROBE = "whisper_prefix_stt"
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "server/whisper_loop"))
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


def _stats(v):
    if v is None or isinstance(v, (str, bytes, bytearray, memoryview)):
        raise ValueError(f"samples must be an iterable of numbers, got {type(v).__name__}")
    clean = []
    for x in v:
        if x is None or isinstance(x, bool):
            continue
        if not isinstance(x, (int, float)):
            continue
        try:
            fx = float(x)
        except OverflowError:
            continue
        if math.isfinite(fx):
            clean.append(max(0.0, fx))
    clean.sort()
    return {"n": len(clean), "p50_ms": round(clean[len(clean) // 2], 1), "max_ms": round(clean[-1], 1)} if clean else {"n": 0}


def main() -> int:
    try:
        import asyncio
        from pipecat.frames.frames import InputAudioRawFrame, VADUserStoppedSpeakingFrame
        from pipecat.pipeline.pipeline import Pipeline
        from pipecat.tests.utils import SleepFrame, run_test
        from whisper_stt import FasterWhisperSTT, load_model
    except Exception as e:
        return skip(PROBE, f"pipecat or faster-whisper not importable ({e!r})")
    if not os.path.isfile(CLIP):
        return skip(PROBE, "probe clip missing; run scripts/voice/make_probe_clip.sh")
    try:
        runs = _parse_runs(os.environ.get("VS_PREFIX_RUNS"), default=5)
        pcm = _load_pcm16(CLIP)
    except Exception as e:
        return fail(PROBE, f"{type(e).__name__}: {e}")
    step = 24000 * 2 * 20 // 1000

    async def one(prefix):
        stt = FasterWhisperSTT(prefix=prefix)
        frames = []
        for j in range(0, len(pcm), step):
            frames += [InputAudioRawFrame(audio=pcm[j:j + step], sample_rate=24000, num_channels=1),
                       SleepFrame(sleep=0.02)]
        try:
            await run_test(Pipeline([stt]), frames_to_send=frames + [VADUserStoppedSpeakingFrame(), SleepFrame(sleep=1.5)],
                           expected_down_frames=None)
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
        return {"stt_ms": stt.last_latency_ms, "text": (stt.transcripts or [""])[-1], "commits": stt.prefix_commits}

    try:
        load_model()
        res = {}
        for mode in (False, True):
            res[mode] = [asyncio.run(one(mode)) for _ in range(runs + 1)][1:]
    except Exception as e:
        return fail(PROBE, f"{type(e).__name__}: {e}")
    full, pre = res[False], res[True]
    full_stats = _stats([r["stt_ms"] for r in full])
    pre_stats = _stats([r["stt_ms"] for r in pre])
    if not full or not pre or full_stats["n"] != len(full) or pre_stats["n"] != len(pre):
        return fail(PROBE, "no transcript produced in some run")
    return ok(PROBE, {
        "full_stt_end_of_speech_ms_p50": full_stats["p50_ms"],
        "prefix_stt_end_of_speech_ms_p50": pre_stats["p50_ms"],
    }, {
        "kind": "MEASURED LOCAL (real faster-whisper tiny.en on box CPU, recorded 4.5 s clip paced at real time, no network, not a live mic)",
        "full": full_stats,
        "prefix": pre_stats,
        "prefix_commits_per_run": [r["commits"] for r in pre],
        "transcript_full": full[-1]["text"],
        "transcript_prefix": pre[-1]["text"],
    })


if __name__ == "__main__":
    sys.exit(main())
