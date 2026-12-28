# Cycle 877: replay start rules on per-window Silero conf sequences rebuilt from VADTRACE start_abort traces.
# Variants (need4, 0.55 everywhere) model a shorter start_secs and a longer boost window; traces end at each abort, so a rule that keeps counting past the last visible row is not credited.
# Honest check of the c876 'mean4>=0.5 rescues 4/4' estimate, which looked at each abort trace alone.
import json, re, statistics as S
from pathlib import Path
R = Path("/workspace/voice-stream/docs/voice/probe-runs")
AB = re.compile(r"start_abort#\d+ reached=(\d+)/(\d+) conf_thr=([\d.]+).*trace\(conf/vol\)=(.*)$")
LOST = ["cycle852_laneD_r5.out", "cycle862_laneC_r11.out", "cycle866_laneC_r6.out", "cycle875_laneA_r10.out"]
def seqs(f):
    out = []; cur = None
    for line in open(R / f, encoding="utf-8", errors="replace"):
        m = AB.search(line.strip())
        if not m: continue
        thr = float(m.group(3)); need = int(m.group(2))
        tr = [float(x.split("/")[0]) for x in m.group(4).split() if "/" in x]
        if cur and cur["thr"] == thr:
            s = cur["seq"]; k = min(len(s), len(tr))
            while k > 0 and s[-k:] != tr[:k]: k -= 1
            if k > 0: s.extend(tr[k:]); continue
        cur = {"thr": thr, "need": need, "seq": list(tr)}; out.append(cur)
    return out
def run(seq, need, ok):
    c = 0
    for i in range(len(seq)):
        c = c + 1 if ok(seq, i) else 0
        if c >= need: return True
    return False
RULES = {
  "raw>=thr (baseline)": lambda thr: (lambda s, i: s[i] >= thr),
  "raw>=thr or mean4>=0.50": lambda thr: (lambda s, i: s[i] >= thr or (i >= 3 and S.mean(s[i-3:i+1]) >= 0.50)),
  "raw>=thr or mean4>=0.45": lambda thr: (lambda s, i: s[i] >= thr or (i >= 3 and S.mean(s[i-3:i+1]) >= 0.45)),
  "raw>=0.40": lambda thr: (lambda s, i: s[i] >= 0.40),
  "4of6>=thr": lambda thr: (lambda s, i: i >= 5 and sum(x >= thr for x in s[i-5:i+1]) >= 4),
}
def with_need(rule, need_override, thr_override=None):
    return (rule, need_override, thr_override)
VARIANTS = {"window2.5s (0.55 on all)": ("raw>=thr (baseline)", None, 0.55),
            "need4 raw>=thr": ("raw>=thr (baseline)", 4, None),
            "need4 raw>=thr or mean4>=0.50": ("raw>=thr or mean4>=0.50", 4, None),
            "need4 + 0.55 on all + mean4>=0.50": ("raw>=thr or mean4>=0.50", 4, 0.55)}
res = {}
for f in LOST:
    ss = seqs(f); res[f] = {"sequences": [{"thr": x["thr"], "need": x["need"], "seq": x["seq"]} for x in ss]}
    for name, mk in RULES.items():
        res[f][name] = [run(x["seq"], x["need"], mk(x["thr"])) for x in ss]
for f in LOST:
    for vn, (rn, nd, th) in VARIANTS.items():
        res[f][vn] = [run(x["seq"], nd or x["need"], RULES[rn](th or x["thr"])) for x in res[f]["sequences"]]
summary = {name: sum(1 for f in LOST if any(res[f][name])) for name in list(RULES) + list(VARIANTS)}
print(json.dumps({"rescued_runs_of_4": summary, "runs": res}, indent=1))
