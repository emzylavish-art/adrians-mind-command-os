#!/usr/bin/env python3
"""Cycle 831: decode wall time of base.en int8 vs float32 (2 threads) on dumped live buffers. Usage: compute_type_timing.py 'glob' N"""
import sys, glob, os, time, json
import numpy as np
from faster_whisper import WhisperModel
files = sorted(glob.glob(os.path.join(sys.argv[1], "stt_*.npy")))[: int(sys.argv[2])]
bufs = [np.load(f).astype(np.float32) for f in files]
out = {}
for ct in ("int8", "float32"):
    m = WhisperModel("base.en", device="cpu", compute_type=ct, cpu_threads=2)
    list(m.transcribe(bufs[0], language="en", beam_size=1, vad_filter=False)[0])
    ms = []
    for a in bufs:
        t = time.perf_counter()
        list(m.transcribe(a, language="en", beam_size=1, vad_filter=False, condition_on_previous_text=False, temperature=0.0)[0])
        ms.append((time.perf_counter() - t) * 1000)
    ms.sort()
    out[ct] = {"n": len(ms), "p50_ms": round(ms[len(ms)//2]), "p90_ms": round(ms[int(len(ms)*0.9)]), "max_ms": round(ms[-1])}
print(json.dumps(out))
