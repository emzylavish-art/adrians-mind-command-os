"""Cycle 823: split llm_start -> llm_first_tok into lock wait (llm_start->llm_lock) and eval (llm_lock->first_tok) from VS-STAGE log lines."""
import re, sys, glob
pat = re.compile(r"VS-STAGE (\w+) src=(\S+) t=([0-9.]+)")
rows = []
for f in sorted(sum((glob.glob(a) for a in sys.argv[1:]), [])):
    marks = {}
    for line in open(f, errors="replace"):
        m = pat.search(line)
        if m:
            marks.setdefault((m.group(2)), {}).setdefault(m.group(1), float(m.group(3)))
    for src, d in marks.items():
        if "llm_start" in d and "llm_first_tok" in d:
            lock = d.get("llm_lock")
            rows.append((f.split("/")[-1], src, (lock - d["llm_start"]) * 1000 if lock else None,
                         (d["llm_first_tok"] - lock) * 1000 if lock else None, (d["llm_first_tok"] - d["llm_start"]) * 1000))
slow = [r for r in rows if r[4] > 1000]
print(f"llm turns n={len(rows)} slow(>1s ttft)={len(slow)}")
for r in slow:
    print(f"  {r[0]} src={r[1]} lock_wait={r[2] if r[2] is None else round(r[2])}ms eval={r[3] if r[3] is None else round(r[3])}ms ttft={round(r[4])}ms")
ok = sorted(r[3] for r in rows if r[4] <= 1000 and r[3] is not None)
lw = sorted(r[2] for r in rows if r[4] <= 1000 and r[2] is not None)
if ok:
    print(f"normal turns: eval p50={round(ok[len(ok)//2])} max={round(ok[-1])}ms; lock_wait p50={round(lw[len(lw)//2])} max={round(lw[-1])}ms")
