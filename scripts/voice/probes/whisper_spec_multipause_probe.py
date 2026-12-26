"""Multi-pause speculative-tail probe: feeds a recorded clip through FasterWhisperSTT's pause
tracker in real time (20 ms frames, real faster-whisper model) and counts spec launches,
misses (speech resumed), gated skips (stale thread still busy) and stale-thread busy time.
Usage: python whisper_spec_multipause_probe.py [clip.pcm] [rate]"""
from __future__ import annotations

import asyncio
import json
import math
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "../../../server/whisper_loop"))
os.environ.setdefault("VS_WHISPER_SPEC_MS", "120")
from whisper_stt import FasterWhisperSTT, join_parts, load_model, to_16k  # noqa: E402


def _has_control_chars(s: str) -> bool:
    return any(ord(c) < 0x20 or ord(c) == 0x7F for c in s)


def _validate_rate(rate: int) -> int:
    if isinstance(rate, bool) or not isinstance(rate, int) or rate < 50 or rate > sys.maxsize:
        raise ValueError(f"rate must be an integer in [50, {sys.maxsize}] Hz, got {rate!r}")
    return rate


def _parse_rate(raw: object, default: int = 24000) -> int:
    _validate_rate(default)
    if raw is None:
        return default
    if isinstance(raw, bool):
        raise ValueError(f"rate must be an integer >= 50 Hz, got {raw!r}")
    if isinstance(raw, int):
        return _validate_rate(raw)
    if isinstance(raw, str):
        if _has_control_chars(raw):
            raise ValueError(f"rate must not contain ASCII control characters, got {raw!r}")
        s = raw.strip()
        if not s:
            raise ValueError(f"rate must be an integer >= 50 Hz, got {raw!r}")
        try:
            n = int(s)
        except ValueError as exc:
            raise ValueError(f"rate must be an integer >= 50 Hz, got {raw!r}") from exc
        return _validate_rate(n)
    raise ValueError(f"rate must be an integer >= 50 Hz, got {raw!r}")


def _parse_cli_args(argv: list[str]) -> tuple[str, int]:
    if len(argv) > 2:
        raise ValueError(f"expected at most 2 arguments ([clip.pcm] [rate]), got {len(argv)}")
    clip_path = "fixtures/audio/probe_clip_24k.pcm"
    if len(argv) >= 1:
        raw_path = argv[0]
        if not isinstance(raw_path, str) or _has_control_chars(raw_path) or not raw_path.strip():
            raise ValueError(f"clip path must be a non-empty string without control chars, got {raw_path!r}")
        clip_path = raw_path.strip()
    clip_rate = _parse_rate(argv[1]) if len(argv) >= 2 else 24000
    return clip_path, clip_rate


def _safe_round(val: object, ndigits: int = 1) -> float | None:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        return None
    try:
        f = float(val)
    except OverflowError:
        return None
    if not math.isfinite(f):
        return None
    return round(f, ndigits)


def _load_pcm16(path: str | os.PathLike[str]) -> bytes:
    if not isinstance(path, (str, os.PathLike)):
        raise ValueError(f"PCM clip path must be a path string, got {path!r}")
    p = os.fspath(path)
    if not isinstance(p, str) or _has_control_chars(p) or not p.strip():
        raise ValueError(f"PCM clip path must be non-empty without control chars, got {path!r}")
    if not os.path.isfile(p):
        raise FileNotFoundError(f"PCM clip not found: {p}")
    with open(p, "rb") as f:
        raw = f.read()
    if len(raw) % 2:
        raw = raw[:-1]
    if len(raw) < 2:
        raise ValueError(f"PCM clip is empty: {p}")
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
        busy.append(max(0.0, (time.perf_counter() - t) * 1000.0))
        return r

    stt._transcribe = timed
    no_gate = (os.environ.get("PROBE_NO_GATE") or "").strip() == "1"
    if no_gate:  # baseline: old behaviour, stale jobs untracked
        stt._retire = lambda job: job.add_done_callback(lambda t: t.cancelled() or t.exception())
    f = rate * 20 // 1000 * 2
    t0 = time.perf_counter()
    try:
        for i in range(0, len(pcm) - f + 1, f):
            before = stt._spec
            stt._buf.extend(pcm[i:i + f])
            stt._track_pause(pcm[i:i + f])
            if stt._spec is not None and stt._spec is not before:
                launches.append(round(i / (2 * rate) * 1000.0))
            await asyncio.sleep(max(0.0, t0 + (i + f) / (2 * rate) - time.perf_counter()))
        rem_start = (len(pcm) // f) * f
        if rem_start < len(pcm):
            stt._buf.extend(pcm[rem_start:])
        # End of speech (as the VAD stop path does): prefix jobs + spec-or-tail, timed from here.
        te = time.perf_counter()
        tail = bytes(stt._buf[stt._commit:])
        spec = stt._spec if (stt._spec and stt._spec[0] == stt._commit
                             and not stt._has_speech(bytes(stt._buf[stt._spec[1]:]))) else None
        parts = list(await asyncio.gather(*stt._jobs)) if stt._jobs else []
        if spec:
            parts.append(await spec[2])
        elif tail and (not stt._jobs or stt._has_speech(tail)):
            parts.append(await asyncio.to_thread(stt._transcribe, to_16k(tail, rate)))
        eos_ms = max(0.0, (time.perf_counter() - te) * 1000.0)
    finally:
        pending_jobs: list[asyncio.Future] = []
        for job in list(stt._jobs) + list(stt._stale):
            if isinstance(job, asyncio.Future):
                if not job.done():
                    job.cancel()
                pending_jobs.append(job)
        if stt._spec and len(stt._spec) >= 3 and isinstance(stt._spec[2], asyncio.Future):
            if not stt._spec[2].done():
                stt._spec[2].cancel()
            pending_jobs.append(stt._spec[2])
        if pending_jobs:
            await asyncio.gather(*pending_jobs, return_exceptions=True)
    text = join_parts([p for p in parts if p])
    return {
        "label": "MEASURED LOCAL (recorded clip, real-time paced 20 ms frames, real faster-whisper "
                 + stt.model_name + ", shared box)",
        "gate": not no_gate,
        "spec_ms": stt.spec_ms,
        "pause_ms": stt.pause_ms,
        "clip_ms": round(len(pcm) / (2 * rate) * 1000.0),
        "spec_launches": len(launches),
        "spec_launch_at_ms": launches,
        "spec_misses": stt.spec_misses,
        "spec_skipped_gated": stt.spec_skipped,
        "spec_promoted": stt.spec_promoted,
        "end_of_speech_stt_ms": _safe_round(eos_ms, 1),
        "text": text,
        "prefix_commits": stt.prefix_commits,
        "stt_call_ms": [r for r in (_safe_round(b, 1) for b in busy) if r is not None],
    }


if __name__ == "__main__":
    clip_path, clip_rate = _parse_cli_args(sys.argv[1:])
    print(json.dumps(asyncio.run(main(clip_path, clip_rate)), indent=1, allow_nan=False))
