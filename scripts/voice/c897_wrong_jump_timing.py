"""Cycle 897: when do wrong 3g->below-150 ms EC lag jumps happen relative to bot speech stop/start, and does the lag recover?"""
import glob, re, sys, datetime as dt
D = "docs/voice/probe-runs"
pat = re.compile(r"VS-ECHOLAG move from_ms=(\d+) to_ms=(\d+) est_ms=\d+ best=([\d.]+)")
ts = lambda l: dt.datetime.strptime(l[11:23], "%H:%M:%S.%f")
to_stop, recovered, final_wrong = [], 0, 0
for c in sys.argv[1:] or [str(x) for x in range(888, 897)]:
    for f in sorted(glob.glob(f"{D}/cycle{c}_lane*_r*.out")):
        L = [l for l in open(f, errors="replace") if l.startswith("2026-")]
        handed = False; cur = None
        for i, l in enumerate(L):
            m = pat.search(l)
            if not m: continue
            a, b = int(m[1]), int(m[2]); cur = b
            if abs(b - a) <= 80: continue
            if not handed and b > 150: handed = True; continue
            if handed and b < 150:
                t0 = ts(l)
                nxt = next((ts(x) for x in L[i:] if "Bot stopped speaking" in x), None)
                to_stop.append(None if nxt is None else (nxt - t0).total_seconds() * 1000)
                later = [int(pat.search(x)[2]) for x in L[i + 1:] if pat.search(x)]
                if any(v >= 150 for v in later): recovered += 1
        if handed and cur is not None and cur < 150: final_wrong += 1
v = sorted(x for x in to_stop if x is not None)
print("wrong jumps", len(to_stop), "ms until next Bot-stopped: p50", v[len(v)//2] if v else None, "within 150 ms:", sum(x <= 150 for x in v), "within 400:", sum(x <= 400 for x in v), "none:", to_stop.count(None))
print("recovered later to >=150:", recovered, "| runs ending with lag <150 after handoff:", final_wrong)
