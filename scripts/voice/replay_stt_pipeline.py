#!/usr/bin/env python3
"""Replay dumped STT buffers through the real FasterWhisperSTT._transcribe (same env/profile as the probe)
and show raw segments + which filter drops them. Usage: replay_stt_pipeline.py N file.npy [...]"""
import sys, os, json
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "../../server/whisper_loop"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "../../server/pipecat"))
import numpy as np
os.environ.pop("VS_WHISPER_DUMP_DIR", None)
import whisper_stt as W  # noqa: E402

n = int(sys.argv[1])
for _kv in os.environ.get("REPLAY_ENV", "").split(","):
    if "=" in _kv:
        os.environ.setdefault(*_kv.split("=", 1))
stt = W.FasterWhisperSTT(model="base.en")
cfg = {k: getattr(stt, k, None) for k in ("temperature", "chunk_auto", "chunk_s", "min_audio_rms", "max_no_speech_prob",
                                          "logprob_min_no_speech", "max_compression_ratio")}
print("cfg", json.dumps(cfg, default=str))
m = W.load_model("base.en")
for p in sys.argv[2:]:
    a = np.load(p).astype(np.float32)
    outs = [stt._transcribe(a) for _ in range(n)]
    extra = {}
    if (w := stt.window_for(a)):
        extra["chunk_length"] = w
    segs, _ = m.transcribe(a, language="en", beam_size=1, vad_filter=False, condition_on_previous_text=False, **extra)
    raw = [dict(t=s.text, nsp=round(s.no_speech_prob, 3), lp=round(s.avg_logprob, 3), cr=round(s.compression_ratio, 2)) for s in segs]
    print(json.dumps({"file": p, "window": extra.get("chunk_length"), "pipeline_outputs": outs, "raw_with_window": raw}))
