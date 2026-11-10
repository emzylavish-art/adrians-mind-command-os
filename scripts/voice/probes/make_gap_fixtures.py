"""Builds gap-length sweep fixtures from fixtures/audio/probe_clip_24k.pcm: two continuously
voiced 400 ms chunks (frames 67-87 and 88-108, every 20 ms frame >= 400 RMS) joined A,gap,B,gap,A,gap,B
with exact zero gaps. Usage: python make_gap_fixtures.py [out_dir] (default /tmp/gaps)."""
import os, sys
out = sys.argv[1] if len(sys.argv) > 1 else "/tmp/gaps"
os.makedirs(out, exist_ok=True)
pcm = open("fixtures/audio/probe_clip_24k.pcm", "rb").read()
F = 480 * 2  # one 20 ms frame at 24 kHz, int16
a, b = pcm[67 * F:87 * F], pcm[88 * F:108 * F]
for g in (120, 160, 200, 240, 280):
    z = b"\0" * (g // 20 * F)
    open(os.path.join(out, f"gap{g}.pcm"), "wb").write(a + z + b + z + a + z + b)
