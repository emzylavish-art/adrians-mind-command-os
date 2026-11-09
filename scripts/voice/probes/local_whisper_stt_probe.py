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

import os
import platform
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
from _common import fail, ok, skip  # noqa: E402

PROBE = "local_whisper_stt"
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
CLIP = os.path.join(ROOT, "fixtures", "audio", "probe_clip_24k.pcm")
MODEL = os.environ.get("VS_WHISPER_MODEL", "tiny.en")
RUNS = int(os.environ.get("VS_WHISPER_RUNS", "5"))


def main() -> int:
    try:
        import numpy as np
        from faster_whisper import WhisperModel
    except Exception as e:
        return skip(PROBE, f"faster-whisper not importable ({e!r}); use .venv-stt")
    if not os.path.isfile(CLIP):
        return skip(PROBE, "probe clip missing; run scripts/voice/make_probe_clip.sh")
    pcm = np.frombuffer(open(CLIP, "rb").read(), dtype=np.int16).astype(np.float32) / 32768.0
    # 24 kHz -> 16 kHz (Whisper input rate), linear interpolation; no disk write.
    n16 = int(len(pcm) * 16000 / 24000)
    audio = np.interp(np.linspace(0, len(pcm) - 1, n16), np.arange(len(pcm)), pcm).astype(np.float32)
    audio_s = len(audio) / 16000
    threads = min(4, os.cpu_count() or 1)
    try:
        t0 = time.perf_counter()
        model = WhisperModel(MODEL, device="cpu", compute_type="int8", cpu_threads=threads,
                             download_root=os.path.join(ROOT, ".models"))
        load_ms = (time.perf_counter() - t0) * 1000.0
        texts, lat = [], []
        for i in range(RUNS + 1):  # first run is warm-up, not counted
            t1 = time.perf_counter()
            segs, _ = model.transcribe(audio, language="en", beam_size=1, vad_filter=False,
                                       condition_on_previous_text=False)
            text = " ".join(s.text.strip() for s in segs)
            ms = (time.perf_counter() - t1) * 1000.0
            if i:
                lat.append(ms)
                texts.append(text)
    except Exception as e:
        return fail(PROBE, f"{type(e).__name__}: {e}")
    lat.sort()
    return ok(PROBE, {
        "model_load_ms": round(load_ms, 1),
        "end_of_audio_to_final_ms_p50": round(lat[len(lat) // 2], 1),
        "end_of_audio_to_final_ms_max": round(lat[-1], 1),
    }, {
        "kind": "MEASURED LOCAL (faster-whisper on box CPU, recorded clip, no network)",
        "model": MODEL, "compute_type": "int8", "cpu_threads": threads,
        "cpu": platform.processor() or platform.machine(),
        "runs": RUNS, "warmup_runs": 1,
        "audio_s": round(audio_s, 2),
        "rtf_p50": round(lat[len(lat) // 2] / 1000.0 / audio_s, 3),
        "transcript": texts[-1],
        "transcripts_identical": len(set(texts)) == 1,
        "note": "STT only; whole-clip batch after end of audio, not streaming partials. Box was shared with other agents (load not isolated).",
    })


if __name__ == "__main__":
    raise SystemExit(main())
