"""Cycle 824: summarize two-lane handoff_ambient probe JSONs (all_ok, v2v, failing cases)."""
import json, glob, sys
pat = sys.argv[1] if len(sys.argv) > 1 else "/tmp/c824_*_r*.json"
v2v, okruns, runs, fails = [], 0, 0, []
for f in sorted(glob.glob(pat)):
    d = json.load(open(f)); runs += 1; okruns += bool(d.get("all_ok"))
    for c in d.get("cases", []):
        for k, v in c.items():
            if k.endswith("_v2v_ms") and isinstance(v, (int, float)): v2v.append(v)
        if not c.get("ok"):
            fails.append((f.split("/")[-1], c.get("name"), {k: c.get(k) for k in ("turn1_stt_text","turn2_stt_text","turn3_stt_text","turn2_v2v_ms","turn3_v2v_ms","post_turn3_false_bargeins","turn3_extra_stt_texts","post_turn3_echo_stt_texts","error","fail_reason") if k in c}))
v2v.sort(); n = len(v2v)
q = lambda p: round(v2v[min(n-1, int(p*n))]) if n else None
print(f"runs {okruns}/{runs} ALL_OK; v2v n={n} p50={q(.5)} p90={q(.9)} max={round(v2v[-1]) if n else None} over1s={sum(x>1000 for x in v2v)}")
for x in fails: print("FAIL", x)
