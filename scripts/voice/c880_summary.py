"""Cycles 881-882 (882: cf credit + harness_starved tag): summarize c880 batch (c875 seeds, both echo opt-ins + START_FRAMES=4/SMOOTH_START=0.5) from /tmp JSONs + .out logs; per-run compare vs c875/c878 outs."""
import json, glob, re, os, sys
from collections import Counter
D = "docs/voice/probe-runs"
def _max_gap_s(t):
    import datetime as _dt
    i = t.find("VS-STT decode#1 start")  # only stalls inside the conversation, not startup/teardown quiet
    t = t[i:] if i >= 0 else ""
    ts = [_dt.datetime.strptime(m, "%H:%M:%S.%f") for m in re.findall(r"^\d{4}-\d\d-\d\d (\d\d:\d\d:\d\d\.\d{3})", t, re.M)]
    return max(((b - a).total_seconds() for a, b in zip(ts, ts[1:])), default=0.0)
def runs(c):
    out = {}
    for f in sorted(glob.glob(f"{D}/cycle{c}_lane*_r*.out")):
        k = re.search(r"lane(\w)_r(\d+)", f).group(0); t = open(f, errors="replace").read()
        m = [l for l in t.splitlines() if l.startswith("{\"profile\"")]
        d = json.loads(m[-1]) if m else {}
        out[k] = dict(ok=bool(d.get("ok")), d=d, seed=d.get("seed"),
            held=t.count("vad_empty_dt_suppressed"), echo_drop=t.count("echo_turn_dropped"),
            early=len(re.findall(r"VS-VADBOOST early_start frames", t)), smooth=len(re.findall(r"VS-VADBOOST smooth_window", t)),
            cf_rescue=t.count("early_start_cf baseline_would_start=0"), cf_latency=t.count("early_start_cf baseline_would_start=1"),
            starved=any(float(w) > 10000 * float(a) for w, a in re.findall(r"VS-STT decode#\d+ SLOW (\d+)ms audio=([\d.]+)s", t)) or (not d.get("ok") and _max_gap_s(t) > 30.0))  # cycle 887: any >30 s gap between log lines = box-wide stall (c886 r5 x4)  # cycle 882: STT wall >10x audio = harness CPU starvation
    return out
q = lambda a, p: round(sorted(a)[min(len(a)-1, int(p*len(a)))], 1) if a else None
res = {}
for c in sys.argv[1:]:
    R = runs(c); v2v = [r["d"][k] for r in R.values() for k in ("turn2_v2v_ms","turn3_v2v_ms") if isinstance(r["d"].get(k),(int,float))]
    bi = [r["d"][k] for r in R.values() for k in ("bargein1_from_speech_onset_ms","bargein2_from_speech_onset_ms") if isinstance(r["d"].get(k),(int,float))]
    fails = [(k, r["seed"], [x for x in ("lag_tracks_handoff",) if r["d"].get(x) is False], r["d"].get("turn3_stt_text"), r["d"].get("post_turn3_false_bargeins"), r["d"].get("error")) for k,r in R.items() if not r["ok"]]
    s = dict(runs=len(R), ok=sum(r["ok"] for r in R.values()), lost_t3=sum(1 for r in R.values() if r["d"] and not r["d"].get("turn3_stt_text")),
        false_bargeins=sum(int(r["d"].get("post_turn3_false_bargeins") or 0) for r in R.values()),
        v2v_n=len(v2v), v2v_p50=q(v2v,.5), v2v_p90=q(v2v,.9), v2v_max=round(max(v2v),1) if v2v else None, v2v_over_1s=sum(x>1000 for x in v2v),
        bargein_p50=q(bi,.5), bargein_max=round(max(bi),1) if bi else None,
        held_runs=sum(r["held"]>0 for r in R.values()), held_lines=sum(r["held"] for r in R.values()),
        echo_drop_runs=sum(r["echo_drop"]>0 for r in R.values()), early_start_runs=sum(r["early"]>0 for r in R.values()), early_start_lines=sum(r["early"] for r in R.values()),
        smooth_runs=sum(r["smooth"]>0 for r in R.values()), cf_rescue_runs=sum(r["cf_rescue"]>0 for r in R.values()), cf_latency_only_lines=sum(r["cf_latency"] for r in R.values()),
        harness_starved=[k for k,r in R.items() if r["starved"]], ok_excl_starved=f'{sum(r["ok"] for r in R.values() if not r["starved"])}/{sum(1 for r in R.values() if not r["starved"])}', fails=fails)
    res[c] = (R, s); print(c, json.dumps(s))
if len(res) > 1:
    base = sys.argv[1]; Rb = res[base][0]
    for c in sys.argv[2:]:
        Rc = res[c][0]
        diff = [(k, Rb[k]["seed"], Rc.get(k,{}).get("seed"), Rb[k]["ok"], Rc.get(k,{}).get("ok")) for k in Rb if Rc.get(k) is None or Rb[k]["ok"] != Rc[k]["ok"]]
        print(f"diff {base} vs {c}:", diff)
for c in res:
    if c in ("880","882","885","886","888","890","891","892"): json.dump(res[c][1], open(f"{D}/cycle{c}_batch_summary.json","w"), indent=1)
