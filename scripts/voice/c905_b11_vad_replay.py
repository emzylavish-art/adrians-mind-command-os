"""Cycle 905: replay c902 B r11 lost-Turn-3 Silero confs (3 start_abort traces) through the real VADAnalyzer + vad_boost, vs ECHO."""
import sys, json; sys.path.insert(0, "server/whisper_loop")
from test_c878_vad_boost_smooth_start import ECHO, C875, C866, _started
B11 = [0.06, 0.32, 0.57, 0.22, 0.27, 0.18, 0.66, 0.47, 0.15, 0.15, 0.57, 0.42]
out = {}
for name, seq in (("b11", B11), ("echo", ECHO), ("c875", C875), ("c866", C866)):
    for sm in (0.5, 0.45, 0.4, 0.35):
        for grace in (False, True):
            ok, _ = _started(seq + [0.0] * 4, start_frames=4, smooth_start=sm, start_grace=grace)
            out[f"{name} smooth={sm} grace={int(grace)}"] = ok
for k, v in out.items(): print(k, v)
json.dump(out, open("docs/voice/probe-runs/cycle905_b11_vad_replay.json", "w"), indent=1)
