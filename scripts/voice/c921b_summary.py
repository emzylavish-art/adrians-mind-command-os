import json,glob,statistics as s
def pct(v,p):
    v=sorted(v); k=(len(v)-1)*p; f=int(k); c=min(f+1,len(v)-1); return round(v[f]+(v[c]-v[f])*(k-f),1)
res={}
for arm in ("off","spec"):
    by={}; pairs={}
    for f in sorted(glob.glob(f"/tmp/c921b_*_{arm}_r*.json")):
        for c in json.load(open(f))["cases"]:
            b=by.setdefault(c["name"],{"ok":0,"n":0,"v":[],"fb":0,"ex":0,"fails":[]})
            b["n"]+=1; b["ok"]+=bool(c.get("ok"))
            if not c.get("ok"): b["fails"].append(c.get("seed"))
            vs=[c[k] for k in ("turn2_v2v_ms","turn3_v2v_ms") if isinstance(c.get(k),(int,float))]
            b["v"]+=vs; b["fb"]+=c.get("post_turn3_false_bargeins",0) or 0; b["ex"]+=len(c.get("turn3_extra_stt_texts") or [])
            pairs[(c["name"],c.get("seed"))]=vs
    res[arm]=pairs
    allv=[x for b in by.values() for x in b["v"]]
    print(arm,"TOTAL ok",sum(b["ok"] for b in by.values()),"/",sum(b["n"] for b in by.values()),"v2v p50",pct(allv,.5),"p90",pct(allv,.9),"max",max(allv),"over1s",sum(x>1000 for x in allv))
    for n,b in sorted(by.items()):
        v=b["v"]; print("  ",n,f"{b['ok']}/{b['n']}","p50",pct(v,.5) if v else None,"p90",pct(v,.9) if v else None,"max",max(v) if v else None,"falseBI",b["fb"],"t3extra",b["ex"],"fails",b["fails"])
d=[]
for k in set(res["off"])&set(res["spec"]):
    a,b=res["off"][k],res["spec"][k]
    if len(a)==len(b): d+=[y-x for x,y in zip(a,b)]
print("paired diffs n",len(d),"mean g0-off",round(s.mean(d),1) if d else None,"median",round(s.median(d),1) if d else None)
