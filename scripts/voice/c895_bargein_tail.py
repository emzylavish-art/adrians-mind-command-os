"""Cycle 895: barge-in onset tail across c891-c893 (bargein1/2_from_speech_onset_ms), per run, with trigger type and net at barge-in."""
import json, glob, re, sys
D = "docs/voice/probe-runs"
rows = []
for c in sys.argv[1:] or ["891", "892", "893"]:
    for f in sorted(glob.glob(f"{D}/cycle{c}_lane*_r*.out")):
        t = open(f, errors="replace").read()
        m = [l for l in t.splitlines() if l.startswith('{"profile"')]
        if not m: continue
        d = json.loads(m[-1])
        trig = re.findall(r"VS-BARGEIN emit trig=(\w+)", t)
        rows.append(dict(run=f.split("/")[-1][:-4], ok=d.get("ok"), b1=d.get("bargein1_from_speech_onset_ms"), b2=d.get("bargein2_from_speech_onset_ms"), trig=trig, hand=d.get("handoff_net"), lag=d.get("lag_trace_by_net_ms", {}).get("3g", {}).get("median")))
q = lambda a, p: round(sorted(a)[min(len(a)-1, int(p*len(a)))], 1) if a else None
for k in ("b1", "b2"):
    a = [r[k] for r in rows if r[k] is not None]
    print(k, "n", len(a), "p50", q(a, .5), "p90", q(a, .9), "max", q(a, 1), ">300", sum(x > 300 for x in a))
b2 = [r for r in rows if r["b2"] is not None]
import statistics as s
lo = [r["lag"] for r in b2 if r["b2"] < 300 and r["lag"]]; hi = [r["lag"] for r in b2 if r["b2"] >= 300 and r["lag"]]
print("3g lag median when b2<300:", s.median(lo) if lo else None, "n", len(lo), "| b2>=300:", s.median(hi) if hi else None, "n", len(hi))
for r in sorted(b2, key=lambda r: -r["b2"])[:6]: print(r["run"], r["ok"], r["b1"], r["b2"], r["lag"], r["trig"][:4])
# residual after subtracting the measured EC lag (echo path delay) of the net active at each barge-in
import json as _j
res1, res2, pairs = [], [], []
for c in sys.argv[1:] or ["891", "892", "893"]:
    for f in sorted(glob.glob(f"{D}/cycle{c}_lane*_r*.out")):
        t = open(f, errors="replace").read(); m = [l for l in t.splitlines() if l.startswith('{"profile"')]
        if not m: continue
        d = _j.loads(m[-1]); L = d.get("lag_trace_by_net_ms", {})
        w, g = L.get("wifi", {}).get("median"), L.get("3g", {}).get("median")
        if d.get("bargein1_from_speech_onset_ms") is not None and w: res1.append(d["bargein1_from_speech_onset_ms"] - w)
        if d.get("bargein2_from_speech_onset_ms") is not None and g: res2.append(d["bargein2_from_speech_onset_ms"] - g); pairs.append((g, d["bargein2_from_speech_onset_ms"]))
print("b1 - wifi_lag: p50", q(res1, .5), "p90", q(res1, .9), "max", q(res1, 1))
print("b2 - 3g_lag: p50", q(res2, .5), "p90", q(res2, .9), "max", q(res2, 1))
if len(pairs) > 2: print("corr(3g_lag, b2)", round(s.correlation([p[0] for p in pairs], [p[1] for p in pairs]), 2))
