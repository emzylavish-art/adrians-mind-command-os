"""Cycle 884: 3G-phase lag median and lag_jumps_blocked, failing vs passing handoff runs (c875-c884)."""
import glob, json, re, statistics as st
rows = []
for f in glob.glob("docs/voice/probe-runs/cycle8[78]*_lane*_r*.out"):
    m = [l for l in open(f, errors="replace").read().splitlines() if l.startswith('{"profile"')]
    if not m: continue
    d = json.loads(m[-1]); g = (d.get("lag_trace_by_net_ms") or {}).get("3g"); ec = d.get("echo_cancel_stats") or {}
    if not g or d.get("lag_tracks_handoff") is None: continue
    rows.append((f.split("/")[-1], d["lag_tracks_handoff"], g["median"], g["n"], ec.get("lag_jumps_blocked"), ec.get("last_lag_ms")))
ok = [r for r in rows if r[1]]; bad = [r for r in rows if not r[1]]
print("runs", len(rows), "fail", len(bad))
for r in bad: print("FAIL", r)
med = sorted(r[2] for r in ok); blk = sorted(r[4] for r in ok)
print("pass 3g median: min", med[0], "p05", med[len(med)//20], "p50", med[len(med)//2])
print("pass lag_jumps_blocked: p50", blk[len(blk)//2], "p95", blk[int(len(blk)*.95)], "max", blk[-1])
print("pass runs with 3g median <120:", sum(m < 120 for m in med))
