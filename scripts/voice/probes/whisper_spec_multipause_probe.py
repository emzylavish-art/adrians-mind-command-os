"""Multi-pause speculative-tail probe: feeds a recorded clip through FasterWhisperSTT's pause
tracker in real time (20 ms frames, real faster-whisper model) and counts spec launches,
misses (speech resumed), gated skips (stale thread still busy) and stale-thread busy time.
Usage: python whisper_spec_multipause_probe.py [clip.pcm] [rate]"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "../../../server/whisper_loop"))
os.environ.setdefault("VS_WHISPER_SPEC_MS", "120")
from whisper_stt import FasterWhisperSTT, join_parts, load_model, to_16k  # noqa: E402


def _validate_rate(rate: int) -> int:
    if isinstance(rate, bool) or not isinstance(rate, int) or rate < 50:
        raise ValueError(f"rate must be an integer >= 50 Hz, got {rate!r}")
    return rate


def _load_pcm16(path: str) -> bytes:
    if not os.path.isfile(path):
        raise FileNotFoundError(f"PCM clip not found: {path}")
    with open(path, "rb") as f:
        raw = f.read()
    if len(raw) % 2:
        raw = raw[:-1]
    if len(raw) < 2:
        raise ValueError(f"PCM clip is empty: {path}")
    return raw


async def main(path: str, rate: int) -> dict:
    rate = _validate_rate(rate)
    pcm = _load_pcm16(path)
    stt = FasterWhisperSTT(prefix=True)
    stt._rate = rate
    load_model(stt.model_name)
    launches, busy = [], []
    orig = stt._transcribe

    def timed(a):
        t = time.perf_counter()
        r = orig(a)
        busy.append((time.perf_counter() - t) * 1000.0)
        return r

    stt._transcribe = timed
    if os.environ.get("PROBE_NO_GATE") == "1":  # baseline: old behaviour, stale jobs untracked
        stt._retire = lambda job: job.add_done_callback(lambda t: t.cancelled() or t.exception())
    f = rate * 20 // 1000 * 2
    t0 = time.perf_counter()
    for i in range(0, len(pcm) - f + 1, f):
        before = stt._spec
        stt._buf.extend(pcm[i:i + f])
        stt._track_pause(pcm[i:i + f])
        if stt._spec is not None and stt._spec is not before:
            launches.append(round(i / (2 * rate) * 1000.0))
        await asyncio.sleep(max(0.0, t0 + (i + f) / (2 * rate) - time.perf_counter()))
    # End of speech (as the VAD stop path does): prefix jobs + spec-or-tail, timed from here.
    te = time.perf_counter()
    tail = bytes(stt._buf[stt._commit:])
    spec = stt._spec if (stt._spec and stt._spec[0] == stt._commit
                         and not stt._has_speech(bytes(stt._buf[stt._spec[1]:]))) else None
    parts = list(await asyncio.gather(*stt._jobs)) if stt._jobs else []
    if spec:
        parts.append(await spec[2])
    elif tail and (not stt._jobs or stt._has_speech(tail)):
        parts.append(await asyncio.to_thread(orig, to_16k(tail, rate)))
    eos_ms = (time.perf_counter() - te) * 1000.0
    if stt._stale:
        await asyncio.gather(*stt._stale, return_exceptions=True)
    text = join_parts([p for p in parts if p])
    return {
        "label": "MEASURED LOCAL (recorded clip, real-time paced 20 ms frames, real faster-whisper "
                 + stt.model_name + ", shared box)",
        "gate": os.environ.get("PROBE_NO_GATE") != "1",
        "spec_ms": stt.spec_ms,
        "pause_ms": stt.pause_ms,
        "clip_ms": round(len(pcm) / (2 * rate) * 1000.0),
        "spec_launches": len(launches),
        "spec_launch_at_ms": launches,
        "spec_misses": stt.spec_misses,
        "spec_skipped_gated": stt.spec_skipped,
        "spec_promoted": stt.spec_promoted,
        "end_of_speech_stt_ms": round(eos_ms, 1),
        "text": text,
        "prefix_commits": stt.prefix_commits,
        "stt_call_ms": [round(b, 1) for b in busy],
    }


if __name__ == "__main__":
    a = sys.argv[1:]
    clip_path = a[0] if a else "fixtures/audio/probe_clip_24k.pcm"
    clip_rate = int(a[1]) if len(a) > 1 else 24000
    print(json.dumps(asyncio.run(main(clip_path, clip_rate)), indent=1, allow_nan=False))
