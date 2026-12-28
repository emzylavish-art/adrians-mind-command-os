# Cycle 870: summarise c870 handoff batch + join probe-labelled echo STT texts to dumped per-segment confidence.
import glob, json, re, statistics as S
from pathlib import Path
R = Path("/workspace/voice-stream")
res = {"runs": [], "echo": [], "real": []}
v2v = []; fails = []
for f in sorted(glob.glob(str(R / "docs/voice/probe-runs/cycle870_lane*_r*.out"))):
    tag = re.search(r"lane(\w)_r(\d+)", f).group(0)
    js = None
    for line in open(f, encoding="utf-8", errors="replace"):
        if line.startswith('{"profile"'):
            js = json.loads(line)
    if js is None:
        fails.append([tag, "no result"]); continue
    for k in ("turn2_v2v_ms", "turn3_v2v_ms"):
        if js.get(k) is not None: v2v.append(js[k])
    echo_t = list(js.get("post_turn3_echo_stt_texts") or []) + list(js.get("turn3_extra_stt_texts") or [])
    if not js.get("ok"):
        bad = [k for k, v in js.items() if v is False and k not in ("ambient", "ok")]
        fails.append([tag, bad, echo_t])
    idx = R / "stt-dumps" / ("c870_" + tag) / "index.jsonl"
    rows = [json.loads(l) for l in open(idx)] if idx.exists() else []
    real_t = {js.get("turn1_stt_text"), js.get("turn2_stt_text"), js.get("turn3_stt_text")}
    for row in rows:
        raw = row.get("raw") or []
        lp = [s["lp"] for s in raw if s.get("lp") is not None]; ns = [s["nsp"] for s in raw if s.get("nsp") is not None]
        if not lp: continue
        m = {"run": tag, "file": row["file"], "secs": row.get("secs"), "text": row["text"], "min_lp": min(lp), "max_nsp": max(ns) if ns else None}
        if row["text"].strip() and row["text"].strip() in [t.strip() for t in echo_t]: res["echo"].append(m)
        elif row["text"] in real_t: res["real"].append(m)
v2v.sort()
res["summary"] = {"runs": 32 - len([x for x in fails if x[1] == "no result"]), "ok": 32 - len(fails), "fails": fails,
  "v2v_n": len(v2v), "v2v_p50": round(S.median(v2v), 1) if v2v else None, "v2v_max": max(v2v) if v2v else None, "v2v_over_1s": sum(x > 1000 for x in v2v)}
rl = [r["min_lp"] for r in res["real"]]; rn = [r["max_nsp"] for r in res["real"] if r["max_nsp"] is not None]
res["summary"]["real_n"] = len(rl)
if rl: res["summary"]["real_lp_min_p50"] = [min(rl), round(S.median(rl), 3)]; res["summary"]["real_nsp_p50_max"] = [round(S.median(rn), 3), max(rn)]
res["summary"]["echo_n"] = len(res["echo"])
del res["real"]
print(json.dumps(res, indent=1))
