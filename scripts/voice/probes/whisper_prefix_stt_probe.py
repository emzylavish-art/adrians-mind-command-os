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

import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
from _common import fail, ok, skip  # noqa: E402

PROBE = "whisper_prefix_stt"
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "server/whisper_loop"))
RUNS = int(os.environ.get("VS_PREFIX_RUNS", "5"))


def _stats(v):
    v = sorted(v)
    return {"n": len(v), "p50_ms": round(v[len(v) // 2], 1), "max_ms": round(v[-1], 1)} if v else {"n": 0}


def main() -> int:
    try:
        import asyncio
        from pipecat.frames.frames import InputAudioRawFrame, VADUserStoppedSpeakingFrame
        from pipecat.pipeline.pipeline import Pipeline
        from pipecat.tests.utils import SleepFrame, run_test
        from whisper_stt import FasterWhisperSTT, load_model
    except Exception as e:
        return skip(PROBE, f"pipecat or faster-whisper not importable ({e!r})")
    pcm = open(os.path.join(ROOT, "fixtures", "audio", "probe_clip_24k.pcm"), "rb").read()
    step = 24000 * 2 * 20 // 1000

    async def one(prefix):
        stt = FasterWhisperSTT(prefix=prefix)
        frames = []
        for j in range(0, len(pcm), step):
            frames += [InputAudioRawFrame(audio=pcm[j:j + step], sample_rate=24000, num_channels=1),
                       SleepFrame(sleep=0.02)]
        await run_test(Pipeline([stt]), frames_to_send=frames + [VADUserStoppedSpeakingFrame(), SleepFrame(sleep=1.5)],
                       expected_down_frames=None)
        return {"stt_ms": stt.last_latency_ms, "text": (stt.transcripts or [""])[-1], "commits": stt.prefix_commits}

    try:
        load_model()
        res = {}
        for mode in (False, True):
            res[mode] = [asyncio.run(one(mode)) for _ in range(RUNS + 1)][1:]
    except Exception as e:
        return fail(PROBE, f"{type(e).__name__}: {e}")
    full, pre = res[False], res[True]
    if not all(r["stt_ms"] for r in full + pre):
        return fail(PROBE, "no transcript produced in some run")
    return ok(PROBE, {
        "full_stt_end_of_speech_ms_p50": _stats([r["stt_ms"] for r in full])["p50_ms"],
        "prefix_stt_end_of_speech_ms_p50": _stats([r["stt_ms"] for r in pre])["p50_ms"],
    }, {
        "kind": "MEASURED LOCAL (real faster-whisper tiny.en on box CPU, recorded 4.5 s clip paced at real time, no network, not a live mic)",
        "full": _stats([r["stt_ms"] for r in full]),
        "prefix": _stats([r["stt_ms"] for r in pre]),
        "prefix_commits_per_run": [r["commits"] for r in pre],
        "transcript_full": full[-1]["text"],
        "transcript_prefix": pre[-1]["text"],
    })


if __name__ == "__main__":
    sys.exit(main())
