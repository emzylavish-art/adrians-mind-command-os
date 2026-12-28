# Cycle 876: survey Silero start_abort traces across traced handoff logs (VS_VAD_TRACE=1) vs lost turn 3.
import glob, json, re, statistics as S
from pathlib import Path
R = Path("/workspace/voice-stream/docs/voice/probe-runs")
AB = re.compile(r"start_abort#\d+ reached=(\d+)/(\d+) conf_thr=([\d.]+).*trace\(conf/vol\)=(.*)$")
runs = []
for f in sorted(R.glob("cycle8[4-7]*_lane*.out")):
    js = None; aborts = []; grace = 0; quiet_max = []
    for line in open(f, encoding="utf-8", errors="replace"):
        if line.startswith('{"profile"'):
            try: js = json.loads(line)
            except Exception: pass
        elif "start_abort#" in line:
            m = AB.search(line.strip())
            if m:
                confs = [float(x.split("/")[0]) for x in m.group(4).split() if "/" in x]
                aborts.append({"reached": int(m.group(1)), "need": int(m.group(2)), "thr": float(m.group(3)), "confs": confs})
        elif "start_grace" in line: grace += 1
        elif "VADTRACE quiet" in line:
            m = re.search(r"max_conf=([\d.]+)", line)
            if m: quiet_max.append(float(m.group(1)))
    if js is None or "turn3_stt_text" not in js: continue
    runs.append({"f": f.name, "lost_t3": js.get("turn3_stt_text") in (None, ""), "aborts": aborts, "grace": grace, "quiet_max": max(quiet_max) if quiet_max else None})
lost = [r for r in runs if r["lost_t3"]]; ok = [r for r in runs if not r["lost_t3"]]
def agg(rs):
    ab = [a for r in rs for a in r["aborts"]]
    means = [S.mean(a["confs"]) for a in ab if a["confs"]]
    return {"runs": len(rs), "runs_with_abort": sum(1 for r in rs if r["aborts"]), "aborts": len(ab),
            "abort_reached_max": max([a["reached"] for a in ab], default=None),
            "abort_trace_mean_conf_p50": round(S.median(means), 3) if means else None,
            "abort_trace_mean_conf_max": round(max(means), 3) if means else None,
            "abort_thr_counts": {str(t): sum(1 for a in ab if a["thr"] == t) for t in sorted({a["thr"] for a in ab})},
            "grace_lines": sum(r["grace"] for r in rs)}
qm = [r["quiet_max"] for r in runs if r["quiet_max"] is not None]
out = {"traced_runs": len(runs), "lost_t3": agg(lost), "ok_t3": agg(ok),
       "quiet_window_max_conf": {"n": len(qm), "p50": S.median(qm) if qm else None, "max": max(qm) if qm else None},
       "lost_runs": [{"f": r["f"], "n_aborts": len(r["aborts"]), "grace": r["grace"],
                      "aborts": [[a["reached"], a["thr"], a["confs"]] for a in r["aborts"]][:6]} for r in lost]}
# what-if: a start window that triggers when the mean of the last 4 trace confs >= X (smoothed start)
for x in (0.45, 0.5, 0.55):
    out[f"lost_runs_rescued_if_mean4>={x}"] = sum(1 for r in lost if any(len(a["confs"]) >= 4 and S.mean(a["confs"][-4:]) >= x for a in r["aborts"]))
    out[f"ok_runs_with_abort_mean4>={x}"] = sum(1 for r in ok if any(len(a["confs"]) >= 4 and S.mean(a["confs"][-4:]) >= x for a in r["aborts"]))
print(json.dumps(out, indent=1))
