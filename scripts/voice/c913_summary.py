import json,glob,statistics as s
def pct(v,p):
    v=sorted(v); k=(len(v)-1)*p; f=int(k); c=min(f+1,len(v)-1); return round(v[f]+(v[c]-v[f])*(k-f),1)
res={}
for arm in ("off","g0"):
    ok=0;n=0;v2v=[];fb=0;split=0;fails=[];pairs={}
    for f in sorted(glob.glob(f"/tmp/c913_*_{arm}_r*.json")):
        d=json.load(open(f))
        for c in d["cases"]:
            n+=1; ok+=bool(c.get("ok"))
            if not c.get("ok"): fails.append((f.split('/')[-1],c.get("seed"),c.get("error") or c.get("fail_reason")))
            vs=[c[k] for k in ("turn2_v2v_ms","turn3_v2v_ms") if isinstance(c.get(k),(int,float))]
            v2v+=vs; fb+=c.get("post_turn3_false_bargeins",0) or 0; split+=len(c.get("turn3_extra_stt_texts") or [])
            pairs[c.get("seed")]=vs
    res[arm]=pairs
    print(arm,"ok",ok,"/",n,"v2v n",len(v2v),"p50",pct(v2v,.5) if v2v else None,"p90",pct(v2v,.9) if v2v else None,"max",max(v2v) if v2v else None,"over1s",sum(x>1000 for x in v2v),"falseBI",fb,"t3extra",split,"fails",fails)
seeds=sorted(set(res["off"])&set(res["g0"])); d=[]
for sd in seeds:
    a,b=res["off"][sd],res["g0"][sd]
    if len(a)==len(b): d+= [y-x for x,y in zip(a,b)]
print("paired seeds",len(seeds),"paired diffs n",len(d),"mean g0-off",round(s.mean(d),1) if d else None,"median",round(s.median(d),1) if d else None)
