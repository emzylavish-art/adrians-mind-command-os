#!/usr/bin/env python3
"""Benchmark faster-whisper chunk_length values on a recorded clip (no key, no network).

Compares chunk_length=30 (default, full 30 s Whisper window), 10, 6 and 5 s.
Model preloaded, 1 warm-up per setting, VS_WINDOW_RUNS runs each.
Reports wall time per call and the transcript so quality loss is visible.
Run with server/pipecat/.venv/bin/python.
"""
from __future__ import annotations

import math
import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
from _common import fail, ok, skip  # noqa: E402

PROBE = "whisper_window_stt"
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


def main() -> int:
    try:
        from whisper_stt import load_model, to_16k
    except Exception as e:
        return skip(PROBE, f"faster-whisper not importable ({e!r})")
    if not os.path.isfile(CLIP):
        return skip(PROBE, "probe clip missing; run scripts/voice/make_probe_clip.sh")
    try:
        runs = _parse_runs(os.environ.get("VS_WINDOW_RUNS"), default=5)
        audio = to_16k(_load_pcm16(CLIP), 24000)
    except Exception as e:
        return fail(PROBE, f"{type(e).__name__}: {e}")
    out = {}
    try:
        m = load_model()
        for cl in (30, 10, 6, 5):
            ts, text = [], ""
            for i in range(runs + 1):
                t0 = time.perf_counter()
                segs, _ = m.transcribe(audio, language="en", beam_size=1, vad_filter=False,
                                       condition_on_previous_text=False, chunk_length=cl)
                text = " ".join(t for s in segs if (t := (getattr(s, "text", "") or "").strip()))
                if i:
                    ms = max(0.0, (time.perf_counter() - t0) * 1000.0)
                    if math.isfinite(ms):
                        ts.append(ms)
            if len(ts) != runs:
                return fail(PROBE, f"incomplete measured runs for chunk_length={cl} ({len(ts)}/{runs})")
            ts.sort()
            out[f"chunk_{cl}s"] = {"n": len(ts), "p50_ms": round(ts[len(ts) // 2], 1),
                                   "max_ms": round(ts[-1], 1), "transcript": text}
    except Exception as e:
        return fail(PROBE, f"{type(e).__name__}: {e}")
    return ok(PROBE, {k: v["p50_ms"] for k, v in out.items()}, {
        "kind": "MEASURED LOCAL (real faster-whisper tiny.en int8 on box CPU, recorded 4.5 s clip, whole-clip calls, no network)",
        "settings": out,
    })


if __name__ == "__main__":
    sys.exit(main())
