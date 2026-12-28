"""Cycle 899: paired old (last_lag at teardown) vs Turn-3-reply median EC lag check."""
import glob, json, sys
D = "docs/voice/probe-runs"
c = sys.argv[1] if len(sys.argv) > 1 else "899"
rows = []
for f in sorted(glob.glob(f"{D}/cycle{c}_lane*_r*.out")):
    m = [l for l in open(f, errors="replace") if l.startswith('{"profile"')]
    if not m: continue
    d = json.loads(m[-1])
    rows.append((f.split("/")[-1][:-4], d.get("ok"), d.get("lag_tracks_handoff"), d.get("lag_tracks_handoff_t3"), d.get("echo_cancel_stats", {}).get("last_lag_ms"), d.get("lag_t3_reply_median_ms"), d.get("lag_t3_reply_n")))
print("runs", len(rows), "ok", sum(bool(r[1]) for r in rows))
print("old check true", sum(r[2] is True for r in rows), "| t3 check true", sum(r[3] is True for r in rows))
for r in rows:
    if r[2] != r[3]: print("DISAGREE", r)
ns = [r[6] for r in rows if r[6] is not None]; meds = sorted(r[5] for r in rows if r[5] is not None)
print("t3 samples per run min/max", min(ns, default=None), max(ns, default=None), "| t3 median lag min/p50/max", meds[0] if meds else None, meds[len(meds)//2] if meds else None, meds[-1] if meds else None)
