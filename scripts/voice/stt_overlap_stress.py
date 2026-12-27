#!/usr/bin/env python3
"""Cycle 829: garbled live decodes (U+FFFD, cr 25, 2x slow) on buffers that replay cleanly. Tests:
  mode=threads: two threads decode at the same time on the ONE shared WhisperModel (load_model cache), as
                overlapping prefix/spec/tail/stale jobs would; counts garbled/empty raw output.
  mode=solo:    one thread (run two processes at once from the shell to test cross-process contention).
Real CPU model (base.en); no network. Usage: stt_overlap_stress.py MODE N file.npy [...]
"""
import os, sys, json, time, threading
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "../../server/whisper_loop"))
import loop_profile  # noqa: E402
loop_profile.apply_process_env()
import numpy as np  # noqa: E402
import whisper_stt as W  # noqa: E402

mode, N = sys.argv[1], int(sys.argv[2])
bufs = [np.load(p).astype(np.float32) for p in sys.argv[3:]]
m = W.load_model("base.en")
res = {"bad": 0, "ms": [], "ex": []}
lock = threading.Lock()

def worker(k):
    for i in range(N):
        a = bufs[(i + k) % len(bufs)]
        t = time.perf_counter()
        segs = list(m.transcribe(a, language="en", beam_size=1, vad_filter=False, condition_on_previous_text=False, temperature=0.0)[0])
        ms = (time.perf_counter() - t) * 1000
        txt = " ".join(s.text for s in segs)
        bad = "\ufffd" in txt or any(s.compression_ratio > 2.4 for s in segs) or not txt.strip()
        with lock:
            res["ms"].append(ms)
            if bad:
                res["bad"] += 1
                if len(res["ex"]) < 3:
                    res["ex"].append({"t": txt[:80], "ms": round(ms), "cr": [round(s.compression_ratio, 1) for s in segs]})

nthr = 2 if mode == "threads" else 1
ths = [threading.Thread(target=worker, args=(k,)) for k in range(nthr)]
[t.start() for t in ths]
[t.join() for t in ths]
ms = sorted(res["ms"])
print(json.dumps({"mode": mode, "pid": os.getpid(), "threads_env": os.environ.get("VS_WHISPER_THREADS"), "decodes": len(ms),
                  "garbled_or_empty": res["bad"], "p50_ms": round(ms[len(ms) // 2]), "max_ms": round(ms[-1]), "examples": res["ex"]}))
