"""Cycle 897: survey committed EC lag jumps (|to-from| > 80 ms) in wifi->3g handoff traces (c888-c896).
After the first jump up past 150 ms (the handoff), a jump back below 150 ms is wrong (3g echo path ~180-310 ms here)."""
import glob, re, sys
from collections import Counter
D = "docs/voice/probe-runs"
pat = re.compile(r"VS-ECHOLAG move from_ms=(\d+) to_ms=(\d+) est_ms=\d+ best=([\d.]+)")
good, bad, runs_bad = [], [], []
for c in sys.argv[1:] or [str(x) for x in range(888, 897)]:
    for f in sorted(glob.glob(f"{D}/cycle{c}_lane*_r*.out")):
        handed = False; rb = 0
        for line in open(f, errors="replace"):
            m = pat.search(line)
            if not m: continue
            a, b, best = int(m[1]), int(m[2]), float(m[3])
            if abs(b - a) <= 80: continue
            if not handed and b > 150:
                handed = True; good.append(best); continue
            if handed:
                (bad if b < 150 else good).append(best)
                rb += b < 150
        if rb: runs_bad.append(f.split("/")[-1][:-4])
def hist(a): return dict(sorted(Counter(round(x, 2) // 0.05 * 0.05 for x in a).items()))
print("good jumps", len(good), "best min", min(good, default=None), {f"{k:.2f}": v for k, v in hist(good).items()})
print("wrong (3g->below150) jumps", len(bad), "best max", max(bad, default=None), {f"{k:.2f}": v for k, v in hist(bad).items()})
print("runs with a wrong jump:", len(runs_bad), runs_bad[:12])
for thr in (0.35, 0.40, 0.45):
    print(f"min_best={thr}: blocks good {sum(x < thr for x in good)}/{len(good)}, wrong {sum(x < thr for x in bad)}/{len(bad)}")
