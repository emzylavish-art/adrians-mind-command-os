import re,glob,json,os,sys
sys.argv=[""]
exec(open("scripts/voice/c902_paired_summary.py").read().replace('("c900","c902")','("c907","c908")'))
rows=[]
for f in sorted(glob.glob("docs/voice/probe-runs/cycle908_lane*_r*.out")):
    run=f.split("cycle908_lane")[1][:-4]
    for line in open(f):
        if "start_abort" not in line: continue
        m=re.search(r"reached=(\d+)/(\d+) conf_thr=([\d.]+).*trace\(conf/vol\)=([\d./ ]+?) zf=([\d. ]+)",line)
        if not m: continue
        reached,need,thr=int(m[1]),int(m[2]),float(m[3])
        cv=[tuple(map(float,x.split("/"))) for x in m[4].split()]
        zf=list(map(float,m[5].split()))
        conf=[c for c,_ in cv]
        # windows below threshold that are mostly zero fill vs real low conf
        low=[i for i,c in enumerate(conf) if c<thr]
        low_zf=[i for i in low if i<len(zf) and zf[i]>=0.5]
        # drop-aware: skip zf>=0.5 windows; count in-trace consecutive above-thr run ending at the end
        run_len=0; best=0
        for i,c in enumerate(conf):
            if i<len(zf) and zf[i]>=0.5: continue
            run_len = run_len+1 if c>=thr else 0
            best=max(best,run_len)
        rows.append(dict(run=run,reached=reached,need=need,thr=thr,conf=conf,zf=zf,low=len(low),low_zf=len(low_zf),drop_aware_best=best,rescued_in_trace=best>=need))
n=len(rows); dropk=sum(1 for r in rows if r["low_zf"]>0); allzf=sum(1 for r in rows if r["low"]>0 and r["low_zf"]==r["low"])
print(f"aborts={n} runs_with_aborts={len(set(r['run'] for r in rows))} aborts_with_any_zf_dip={dropk} aborts_all_dips_zf={allzf} rescued_in_trace={sum(r['rescued_in_trace'] for r in rows)}")
for r in rows: print(r["run"],f"{r['reached']}/{r['need']}",r["thr"],"conf",r["conf"],"zf",r["zf"],"best",r["drop_aware_best"])
json.dump(rows,open("docs/voice/probe-runs/cycle908_zf_aborts.json","w"),indent=1)
