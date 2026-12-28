"""Cycle 882: counterfactual credit on the c877-rebuilt Silero sequences (c875/c866/c862) with START_FRAMES=4 (+/- SMOOTH_START=0.5)."""
import sys; sys.path.insert(0, "server/whisper_loop")
from test_c878_vad_boost_smooth_start import C875, C866, C862, ECHO, _started
import vad_boost
for name, seq in (("c875", C875), ("c866", C866), ("c862", C862), ("echo", ECHO)):
    for kw in ({"start_frames": 4}, {"start_frames": 4, "smooth_start": 0.5}):
        for k in ("early_starts", "early_start_rescues", "early_start_latency_only", "smooth_windows"): vad_boost.stats.pop(k, None)
        ok, _ = _started(seq + [0.0] * 4, **kw)
        s = vad_boost.stats
        print(name, kw, "started", ok, "early", s.get("early_starts", 0), "rescue", s.get("early_start_rescues", 0), "latency_only", s.get("early_start_latency_only", 0), "smooth", s.get("smooth_windows", 0))
