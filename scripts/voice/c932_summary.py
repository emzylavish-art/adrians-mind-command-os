import json,glob,re,statistics as S,sys
ref2="what is the weather like in lagos"; ref3="and so my fellow americans"
def norm(t): return re.sub(r"[^a-z ]","",(t or "").lower()).split()
def wer(h,r):
    h,r=norm(h),r.split(); d=list(range(len(h)+1))
    for i,rw in enumerate(r,1):
        p=d[:]; d[0]=i
        for j,hw in enumerate(h,1): d[j]=min(p[j]+1,d[j-1]+1,p[j-1]+(hw!=rw))
    return d[-1]/len(r)
def pct(v,q):
    v=sorted(v); return round(v[min(len(v)-1,int(q*len(v)))],0) if v else None
for arm in ("rmv","pad200","pad300"):
    ok=tot=0; v2v=[]; w2=[]; w3=[]; ex2=0; n2=0; fb=0; fails=[]; sto=[]; stf=[]; hits=0
    for f in sorted(glob.glob(f"/tmp/c932_{dict(rmv="A",pad200="B",pad300="C")[arm]}_{arm}_r*.json")):
        d=json.load(open(f)); rs=d.get("cases",[]) if isinstance(d,dict) else d
        for r in rs:
            if not isinstance(r,dict) or "ok" not in r: continue
            tot+=1; ok+=bool(r["ok"])
            if not r["ok"]: fails.append((f.split("/")[-1],r.get("name"),r.get("seed")))
            for k in ("turn2_v2v_ms","turn3_v2v_ms"):
                if r.get(k) is not None: v2v.append(r[k])
            if "turn2_stt_text" in r: n2+=1; w=wer(r["turn2_stt_text"],ref2); w2.append(w); ex2+=(w==0)
            if "turn3_stt_text" in r: w3.append(wer(r["turn3_stt_text"],ref3))
            fb+=r.get("post_turn3_false_bargeins") or 0
    for f in glob.glob(f"/workspace/voice-stream/docs/voice/probe-runs/cycle932_lane*_{arm}_r*.out"):
        t=open(f,errors="ignore").read(); hits+=len(re.findall(r"spec (hit|promot)",t,re.I))
    print(arm,f"ok {ok}/{tot}","v2v p50",pct(v2v,.5),"p90",pct(v2v,.9),"over1s",sum(x>1000 for x in v2v),"n",len(v2v),
      "t2WER %.3f exact %d/%d"%(S.mean(w2) if w2 else -1,ex2,n2),"t3WER %.3f"%(S.mean(w3) if w3 else -1),"falseBI",fb,"spec_hits",hits,"fails",fails)
