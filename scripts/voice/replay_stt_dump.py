#!/usr/bin/env python3
"""Replay saved STT input buffers (VS_WHISPER_DUMP_DIR .npy) through faster-whisper offline.

Usage: replay_stt_dump.py <file.npy> [<file.npy> ...]
Prints per-file: duration, RMS/peak, active-speech fraction, and the decode under several settings.
Real CPU decode, no network.
"""
import sys, json
import numpy as np
from faster_whisper import WhisperModel

m = WhisperModel("base.en", device="cpu", compute_type="int8")
SETTINGS = {
    "default_vad": dict(vad_filter=True, beam_size=1),
    "no_vad": dict(vad_filter=False, beam_size=1),
    "no_vad_beam5": dict(vad_filter=False, beam_size=5),
    "vad_thr0.3": dict(vad_filter=True, beam_size=1, vad_parameters=dict(threshold=0.3)),
    "no_vad_t0.2_rp1.1": dict(vad_filter=False, beam_size=1, temperature=0.2, repetition_penalty=1.1),
}
for p in sys.argv[1:]:
    a = np.load(p).astype(np.float32)
    fr = a[: len(a) // 320 * 320].reshape(-1, 320)
    frms = np.sqrt((fr ** 2).mean(1)) if len(fr) else np.zeros(1)
    row = {"file": p, "secs": round(len(a) / 16000, 3), "rms": round(float(np.sqrt((a ** 2).mean())), 4),
           "peak": round(float(np.abs(a).max()), 4), "active_frac_20ms_gt0.02": round(float((frms > 0.02).mean()), 3)}
    for k, kw in SETTINGS.items():
        segs, info = m.transcribe(a, language="en", condition_on_previous_text=False, **kw)
        segs = list(segs)
        row[k] = " ".join(s.text.strip() for s in segs)
        if k == "no_vad":
            row["no_vad_nsp"] = [round(s.no_speech_prob, 3) for s in segs]
            row["no_vad_avg_lp"] = [round(s.avg_logprob, 3) for s in segs]
    print(json.dumps(row))
