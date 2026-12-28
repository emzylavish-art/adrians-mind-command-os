"""Cycle 885: where the v2v tail goes. Per turn 2/3: stage deltas (llm queue, first token, first clause, TTS first audio) vs probe v2v, c880+c882."""
import glob, json, re, sys
rx = re.compile(r"VS-STAGE (\w+) src=(\d+) t=([\d.]+)")
rows = []
for f in sorted(glob.glob("docs/voice/probe-runs/cycle88[02]_lane*_r*.out")):
    t = open(f, errors="replace").read()
    m = [l for l in t.splitlines() if l.startswith('{"profile"')]
    if not m: continue
    d = json.loads(m[-1]); turns = {}
    for st, src, ts in rx.findall(t):
        turns.setdefault(src, {}).setdefault(st, float(ts))  # first occurrence per stage
    srcs = sorted(turns, key=lambda s: turns[s].get("llm_start", 1e18))
    for idx, key in ((1, "turn2_v2v_ms"), (2, "turn3_v2v_ms")):
        if idx >= len(srcs) or not isinstance(d.get(key), (int, float)): continue
        s = turns[srcs[idx]]
        g = lambda a, b: round((s[b] - s[a]) * 1000, 1) if a in s and b in s else None
        rows.append(dict(run=f.split("/")[-1][:-4], turn=idx + 1, v2v=d[key], net=d.get("final_net"), first_tok=g("llm_start", "llm_first_tok"),
                         clause=g("llm_first_tok", "llm_first_clause"), tts=g("tts_start", "tts_first_audio"), server=g("llm_start", "tts_first_audio")))
rows.sort(key=lambda r: r["v2v"])
n = len(rows); q = lambda a, p: sorted(a)[min(len(a) - 1, int(p * len(a)))]
print("turns", n)
for k in ("v2v", "server", "first_tok", "clause", "tts"):
    a = [r[k] for r in rows if r[k] is not None]
    print(f"{k}: p50 {q(a,.5)} p90 {q(a,.9)} max {max(a)}")
tail = rows[int(n * .9):]
print("slowest 10% (v2v, server, first_tok, clause, tts, outside=v2v-server):")
for r in tail:
    print(r["run"], "t%d" % r["turn"], r["v2v"], r["server"], r["first_tok"], r["clause"], r["tts"], round(r["v2v"] - (r["server"] or 0), 1))
a = [r for r in rows if r["server"] is not None]
import statistics as S
for k in ("first_tok", "clause", "tts", "server"):
    xs = [r[k] for r in a]; ys = [r["v2v"] for r in a]
    mx, my = S.mean(xs), S.mean(ys)
    cov = sum((x - mx) * (y - my) for x, y in zip(xs, ys)); vx = sum((x - mx) ** 2 for x in xs); vy = sum((y - my) ** 2 for y in ys)
    print(f"corr(v2v,{k}) = {cov / (vx * vy) ** .5:.2f}")
