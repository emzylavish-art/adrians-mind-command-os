#!/usr/bin/env python3
"""Local Whisper STT probe for the whisper_loop path (no key, no network after model download).

Runs faster-whisper on this box's CPU over fixtures/audio/probe_clip_24k.pcm (real recorded
speech) and times end-of-audio -> final transcript: the clip is fully available, then
transcribe() is timed until the last segment text is out. This is the STT share of the
whisper_loop v2v budget on this box. Model load is timed separately (once per process).
Run: .venv-stt/bin/python scripts/voice/probes/local_whisper_stt_probe.py
Env: VS_WHISPER_MODEL (default tiny.en), VS_WHISPER_RUNS (default 5).
"""

from __future__ import annotations

import math
import os
import platform
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
from _common import fail, ok, skip  # noqa: E402

PROBE = "local_whisper_stt"
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
CLIP = os.path.join(ROOT, "fixtures", "audio", "probe_clip_24k.pcm")
DEFAULT_MODEL = "tiny.en"


def _has_control_chars(s: str) -> bool:
    return any(ord(c) < 0x20 or ord(c) == 0x7F for c in s)


def _validate_path(raw: object, name: str = "path") -> str:
    if not isinstance(raw, (str, os.PathLike)):
        raise ValueError(f"{name} must be a path or str, got {type(raw).__name__}")
    raw_s = os.fspath(raw)
    if not isinstance(raw_s, str) or not raw_s.strip() or _has_control_chars(raw_s):
        raise ValueError(f"{name} must be a non-empty str path without ASCII control characters")
    return raw_s


def _parse_model(raw: str | None, default: str = DEFAULT_MODEL) -> str:
    if not isinstance(default, str) or not default.strip() or _has_control_chars(default):
        raise ValueError(f"default VS_WHISPER_MODEL must be a non-empty string without control chars, got {default!r}")
    if raw is None:
        return default.strip()
    if not isinstance(raw, str) or _has_control_chars(raw) or not raw.strip():
        raise ValueError(f"VS_WHISPER_MODEL must be a non-empty string without control chars, got {raw!r}")
    return raw.strip()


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


def _load_pcm16_as_16k(path: str | os.PathLike[str], src_sr: int = 24000):
    import numpy as np

    p = _validate_path(path, "path")
    if isinstance(src_sr, bool) or not isinstance(src_sr, int) or src_sr <= 0:
        raise ValueError(f"src_sr must be a positive int, got {src_sr!r}")
    with open(p, "rb") as f:
        raw = f.read()
    if len(raw) % 2:
        raw = raw[:-1]
    if len(raw) < 2:
        raise ValueError(f"PCM clip is empty: {path}")
    pcm = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if src_sr == 16000:
        return pcm
    n16 = max(1, (len(pcm) * 16000) // src_sr)
    return np.interp(np.linspace(0, len(pcm) - 1, n16), np.arange(len(pcm)), pcm).astype(np.float32)


def main() -> int:
    try:
        import numpy as np  # noqa: F401
        from faster_whisper import WhisperModel
    except Exception as e:
        return skip(PROBE, f"faster-whisper not importable ({e!r}); use .venv-stt")
    if not os.path.isfile(CLIP):
        return skip(PROBE, "probe clip missing; run scripts/voice/make_probe_clip.sh")
    try:
        runs = _parse_runs(os.environ.get("VS_WHISPER_RUNS"), default=5)
        model_name = _parse_model(os.environ.get("VS_WHISPER_MODEL"))
        audio = _load_pcm16_as_16k(CLIP, src_sr=24000)
    except Exception as e:
        return fail(PROBE, f"{type(e).__name__}: {e}")
    audio_s = len(audio) / 16000.0
    threads = min(4, os.cpu_count() or 1)
    try:
        t0 = time.perf_counter()
        model = WhisperModel(model_name, device="cpu", compute_type="int8", cpu_threads=threads,
                             download_root=os.path.join(ROOT, ".models"))
        load_ms = max(0.0, (time.perf_counter() - t0) * 1000.0)
        if not math.isfinite(load_ms):
            return fail(PROBE, "non-finite model_load_ms")
        texts, lat = [], []
        for i in range(runs + 1):  # first run is warm-up, not counted
            t1 = time.perf_counter()
            segs, _ = model.transcribe(audio, language="en", beam_size=1, vad_filter=False,
                                       condition_on_previous_text=False)
            text = " ".join(t for s in segs if (t := (getattr(s, "text", "") or "").strip()))
            ms = max(0.0, (time.perf_counter() - t1) * 1000.0)
            if i and math.isfinite(ms):
                lat.append(ms)
                texts.append(text)
    except Exception as e:
        return fail(PROBE, f"{type(e).__name__}: {e}")
    if len(lat) != runs:
        return fail(PROBE, f"incomplete measured runs ({len(lat)}/{runs})")
    lat.sort()
    return ok(PROBE, {
        "model_load_ms": round(load_ms, 1),
        "end_of_audio_to_final_ms_p50": round(lat[len(lat) // 2], 1),
        "end_of_audio_to_final_ms_max": round(lat[-1], 1),
    }, {
        "kind": "MEASURED LOCAL (faster-whisper on box CPU, recorded clip, no network)",
        "model": model_name, "compute_type": "int8", "cpu_threads": threads,
        "cpu": platform.processor() or platform.machine(),
        "runs": len(lat), "warmup_runs": 1,
        "audio_s": round(audio_s, 2),
        "rtf_p50": round(lat[len(lat) // 2] / 1000.0 / audio_s, 3) if audio_s > 0 else None,
        "transcript": texts[-1],
        "transcripts_identical": len(set(texts)) == 1,
        "note": "STT only; whole-clip batch after end of audio, not streaming partials. Box was shared with other agents (load not isolated).",
    })


if __name__ == "__main__":
    raise SystemExit(main())
