#!/usr/bin/env python3
"""Cycle 828: does in-process llama.cpp / Piper work running beside a faster-whisper decode corrupt it?

Live runs (c827/c828) produced garbled, high-confidence decodes (U+FFFD tokens, cr 25, 2x slower) on buffers
that replay cleanly offline. This decodes the captured buffers N times solo, then N times while LLM
generation and Piper synthesis loop in background threads of the same process, and counts garbled raw output.
Real CPU models; no network. Usage: stt_concurrency_stress.py N file.npy [...]
"""
import os, sys, json, time, threading
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "../../server/whisper_loop"))
import loop_profile  # noqa: E402
loop_profile.apply_process_env()
import numpy as np  # noqa: E402
import whisper_stt as W  # noqa: E402
import local_llm as L  # noqa: E402
import piper_tts as P  # noqa: E402

N = int(sys.argv[1])
bufs = [np.load(p).astype(np.float32) for p in sys.argv[2:]]
m = W.load_model("base.en")
llm = L.load_llm()
voice = P.load_voice()
stop = threading.Event()
counts = {"llm_tokens": 0, "tts_chunks": 0}

def llm_loop():
    while not stop.is_set():
        for _ in llm.create_completion("Tell me a long story about the weather in Lagos.", max_tokens=64, stream=True):
            counts["llm_tokens"] += 1
            if stop.is_set():
                break

def tts_loop():
    while not stop.is_set():
        it = voice.synthesize("What is the weather like in Lagos today? It is warm and humid.") if hasattr(voice, "synthesize") else []
        for _ in it:
            counts["tts_chunks"] += 1
            if stop.is_set():
                break

def run(label):
    bad, ms = 0, []
    examples = []
    for i in range(N):
        for a in bufs:
            t = time.perf_counter()
            segs, _ = m.transcribe(a, language="en", beam_size=1, vad_filter=False, condition_on_previous_text=False, temperature=0.0)
            segs = list(segs)
            ms.append((time.perf_counter() - t) * 1000)
            txt = " ".join(s.text for s in segs)
            if "\ufffd" in txt or any(s.compression_ratio > 2.4 for s in segs) or not txt.strip():
                bad += 1
                if len(examples) < 3:
                    examples.append(txt[:80])
    ms.sort()
    print(json.dumps({"mode": label, "decodes": len(ms), "garbled_or_empty": bad, "p50_ms": round(ms[len(ms) // 2]),
                      "max_ms": round(ms[-1]), "examples": examples, **counts}))

run("solo")
ths = [threading.Thread(target=llm_loop, daemon=True), threading.Thread(target=tts_loop, daemon=True)]
for th in ths:
    th.start()
time.sleep(0.5)
run("with_llm_and_tts_threads")
stop.set()
for th in ths:
    th.join(timeout=30)
