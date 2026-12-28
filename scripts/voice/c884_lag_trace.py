"""Cycle 884: after the lag first reaches 3G range (>=150 ms), how far does it fall back and through which update path?"""
import glob, re, json
from collections import Counter
rx = re.compile(r"VS-ECHOLAG (move|hold) from_ms=(\w+) to_ms=(\w+) est_ms=(\d+) best=([\d.]+) erl=(\w+) dt=(\d)")
agg = Counter(); out = {}
for f in sorted(glob.glob("docs/voice/probe-runs/cycle884_lane*_r*.out")):
    in3g = False; low = []; steps = Counter()
    for m in rx.finditer(open(f, errors="replace").read()):
        kind, fr, to, est, best, erl, dt = m.groups()
        if to == "na" or fr == "na":
            continue
        fr, to, best = int(fr), int(to), float(best)
        if not in3g and to >= 150:
            in3g = True; continue
        if in3g and kind == "move":
            d = to - fr
            path = "small" if abs(d) <= 40 else "jump"
            steps[(path, "down" if d < 0 else "up")] += 1
            if to < 120:
                low.append((fr, to, best, erl, path))
                agg[(path, "best<0.30" if best < 0.30 else "best>=0.30", erl)] += 1
    out[f.split("/")[-1]] = dict(below120_moves=len(low), min_to=min([x[1] for x in low], default=None), steps={f"{a}_{b}": c for (a, b), c in steps.items()}, first_low=low[:3])
for k, v in out.items():
    print(k, json.dumps(v))
print("agg below-120 moves by path/best/erl:", dict(agg))
