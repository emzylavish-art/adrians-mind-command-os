#!/usr/bin/env python3
"""Cycle 831: does a per-second token cap (max_new_tokens = ceil(secs*RATE)+BASE) change any clean decode?
Decodes every dumped buffer under DIR glob with and without the cap (base.en, temp 0, live settings) and
reports text mismatches + max tokens/sec seen. Usage: token_cap_check.py RATE BASE 'stt-dumps/c830_*'"""
import sys, glob, json, math, os
import numpy as np
from faster_whisper import WhisperModel
rate, base, pat = float(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
m = WhisperModel("base.en", device="cpu", compute_type=os.environ.get("CAP_CT", "int8"), cpu_threads=int(os.environ.get("CAP_THREADS", "2")))
files = sorted(glob.glob(os.path.join(pat, "stt_*.npy")))
mism, tps, capped_hits = [], [], 0
for f in files:
    a = np.load(f).astype(np.float32)
    secs = len(a) / 16000
    kw = dict(language="en", beam_size=1, vad_filter=False, condition_on_previous_text=False, temperature=0.0)
    s0 = list(m.transcribe(a, **kw)[0])
    cap = math.ceil(secs * rate) + base
    s1 = list(m.transcribe(a, max_new_tokens=cap, **kw)[0])
    t0 = " ".join(s.text for s in s0); t1 = " ".join(s.text for s in s1)
    n0 = sum(len(s.tokens) for s in s0)
    tps.append(n0 / secs)
    if n0 >= cap:
        capped_hits += 1
    if t0 != t1:
        mism.append({"f": f, "secs": round(secs, 2), "cap": cap, "n0": n0, "t0": t0[:60], "t1": t1[:60]})
tps.sort()
print(json.dumps({"files": len(files), "rate": rate, "base": base, "text_mismatches": len(mism), "uncapped_tokens_ge_cap": capped_hits,
                  "tokens_per_sec_p50": round(tps[len(tps)//2], 2), "tokens_per_sec_max": round(tps[-1], 2), "mismatch_examples": mism[:4]}))
