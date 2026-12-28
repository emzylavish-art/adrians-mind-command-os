"""Cycle 898: paired old (last_lag at teardown) vs new (median lag during post-handoff Turn-2 reply) lag check."""
import glob, json, sys
D = "docs/voice/probe-runs"
c = sys.argv[1] if len(sys.argv) > 1 else "898"
rows = []
for f in sorted(glob.glob(f"{D}/cycle{c}_lane*_r*.out")):
    m = [l for l in open(f, errors="replace") if l.startswith('{"profile"')]
    if not m: continue
    d = json.loads(m[-1])
    rows.append((f.split("/")[-1][:-4], d.get("ok"), d.get("lag_tracks_handoff"), d.get("lag_tracks_handoff_reply"), d.get("echo_cancel_stats", {}).get("last_lag_ms"), d.get("lag_t2_reply_median_ms"), d.get("lag_t2_reply_n")))
print("runs", len(rows), "ok", sum(bool(r[1]) for r in rows))
print("old check true", sum(r[2] is True for r in rows), "| new check true", sum(r[3] is True for r in rows))
for r in rows:
    if r[2] != r[3]: print("DISAGREE", r)
ns = [r[6] for r in rows if r[6] is not None]
print("reply samples per run min/max", min(ns, default=None), max(ns, default=None))
