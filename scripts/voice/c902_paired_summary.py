import json,glob,os,statistics as S
def load(c):
    R={}
    for L in "ABCD":
        for i in range(1,13):
            f=f"/tmp/{c}_{L}_r{i}.json"
            if not os.path.exists(f): continue
            d=json.load(open(f)); d=d[0] if isinstance(d,list) else d
            d=(d.get("cases") or d.get("results") or [d])[0] if isinstance(d,dict) and ("cases" in d or "results" in d) else d
            R[f"{L}{i}"]=d
    return R
def pct(v,p): v=sorted(v); return v[min(len(v)-1,int(round(p*(len(v)-1))))]
for c in ("c900","c902"):
    R=load(c)
    if not R: print(c,"missing"); continue
    ok=sum(1 for d in R.values() if d.get("ok"))
    lost=[k for k,d in R.items() if not d.get("turn3_stt_text") or not d.get("turn3_audio_bytes")]
    fb=sum(d.get("post_turn3_false_bargeins") or 0 for d in R.values())
    v=[x for d in R.values() for x in (d.get("turn2_v2v_ms"),d.get("turn3_v2v_ms")) if x is not None]
    b=[x for d in R.values() for x in (d.get("bargein1_from_speech_onset_ms"),d.get("bargein2_from_speech_onset_ms")) if x is not None]
    fails={k:[f for f in ("lag_tracks_handoff_t3","lag_tracks_handoff") if d.get(f) is False] for k,d in R.items() if not d.get("ok")}
    t3=sum(1 for d in R.values() if d.get("lag_tracks_handoff_t3"))
    print(c,f"n={len(R)} ok={ok} lost_t3={lost} false_bargeins={fb} t3lag_true={t3} v2v p50={pct(v,.5):.0f} p90={pct(v,.9):.0f} max={max(v):.0f} bargein p50={pct(b,.5):.0f} max={max(b):.0f} fails={fails}")
