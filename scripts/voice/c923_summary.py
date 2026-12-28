import json,glob,re,statistics as s
def pct(v,p):
    v=sorted(v); k=(len(v)-1)*p; f=int(k); c=min(f+1,len(v)-1); return round(v[f]+(v[c]-v[f])*(k-f),1)
for arm in ("spec","off"):
    se=[]; fails=[]; n=ok=0
    for f in sorted(glob.glob(f"docs/voice/probe-runs/cycle923_{arm}_r*.out")):
        for line in open(f, errors="ignore"):
            line=line.strip()
            if not (line.startswith("{") and '"profile"' in line): continue
            try: d=json.loads(line)
            except Exception: continue
            name=d.get("profile","?")+"/"+d.get("case",d.get("name","?"))
            n+=1; ok+=bool(d.get("ok"))
            if not d.get("ok"): fails.append((f.split("_")[-1][:-4],name,{k:d.get(k) for k in ("turn2_stt_text","turn2_v2v_ms","turn2_speech_end_to_first_ws_audio_ms","post_turn2_false_bargeins","turn1_bleed_after_ack_bytes") if k in d}))
            v=d.get("turn2_speech_end_to_first_ws_audio_ms")
            if isinstance(v,(int,float)): se.append(v)
    print(arm,"cases ok",ok,"/",n,"speech_end->first_audio n",len(se),"p50",pct(se,.5) if se else None,"p90",pct(se,.9) if se else None,"max",max(se) if se else None,"over1s",sum(x>1000 for x in se))
    for x in fails: print("   FAIL",x)
