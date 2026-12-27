"""Cycle 863: survey lag_tracks_handoff and per-net lag medians across batch probe logs."""
import glob, json, re, sys
from collections import defaultdict
rows = defaultdict(list)
for f in sorted(glob.glob("docs/voice/probe-runs/cycle8[45]*_lane*_r*.out") + glob.glob("docs/voice/probe-runs/cycle86*_lane*_r*.out")):
    cyc = re.search(r"cycle(\d+[a-z]*)_", f).group(1)
    for line in open(f):
        if line.startswith("{") and '"lag_tracks_handoff"' in line:
            d = json.loads(line)
            ln = d.get("lag_trace_by_net_ms", {})
            rows[cyc].append((f.split("/")[-1], d.get("lag_tracks_handoff"), d.get("start_net"), d.get("handoff_net"),
                              ln.get("wifi", {}).get("median"), ln.get("3g", {}).get("median"), ln.get("3g", {}).get("n"), d.get("ok")))
tot = miss = 0
for cyc, rs in rows.items():
    m = [r for r in rs if r[1] is False]; tot += len(rs); miss += len(m)
    med3 = sorted(r[5] for r in rs if r[5] is not None)
    print(f"c{cyc}: n={len(rs)} lag_miss={len(m)} 3g_median_range={med3[0] if med3 else None}-{med3[-1] if med3 else None}")
    for r in m: print("   MISS", r)
print("TOTAL", tot, "miss", miss)
low = [(c, r) for c, rs in rows.items() for r in rs if r[5] is not None and r[5] < 180]
print("3g median <180ms:", len(low)); [print("  ", c, r) for c, r in low[:12]]
