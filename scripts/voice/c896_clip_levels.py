"""Cycle 896: source level / onset ramp of the two barge-in clips at 8 kHz as the probe loads them.
Barge-in 1 uses clip2 (synth_pause_clip), barge-in 2 uses clip3 = clip1 (probe_clip)."""
import sys, numpy as np
sys.path.insert(0, "scripts/voice/probes")
import pipecat_ws_handoff_ambient_acoustic_bargein_probe as P
from pathlib import Path
R = P.ROOT
for name, path, mx in (("bargein1=clip2 synth_pause", R / "fixtures/audio/synth_pause_clip_24k.pcm", 2.4), ("bargein2=clip1 probe_clip", R / "fixtures/audio/probe_clip_24k.pcm", 3.2)):
    x = P._load_clip_f32(path, 8000, max_secs=mx, pad_silence_s=1.0).astype(np.float64)
    fr = x[: len(x) // 160 * 160].reshape(-1, 160)
    rms = np.sqrt((fr ** 2).mean(1))
    lead = P._leading_silence_ms(x.astype(np.float32), 8000, 160)
    i0 = int(lead // 20)
    act = rms[rms > 0.1 * rms.max()]
    print(f"{name}: peak_rms={rms.max():.0f} active_mean_rms={act.mean():.0f} lead_ms={lead:.0f}")
    print("  first 15 frames after lead (rms):", " ".join(f"{v:.0f}" for v in rms[i0:i0 + 15]))
    for thr in (3500, 5000, 8000):
        k = next((j for j, v in enumerate(rms[i0:]) if v >= thr), None)
        print(f"  frames to rms>={thr}: {k} ({None if k is None else k*20} ms)")
