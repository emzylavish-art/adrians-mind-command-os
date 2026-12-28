import json,glob,collections
def pct(v,p):
    v=sorted(v); return v[min(len(v)-1,int(round(p*(len(v)-1))))] if v else None
G=collections.defaultdict(list)
for f in sorted(glob.glob("/tmp/c912_*_r*.json")):
    d=json.load(open(f))
    arr=d if isinstance(d,list) else (d.get("cases") or d.get("results") or [d])
    for x in arr: G[x.get("name")].append((f.split("/")[-1][5:-5],x))
out={}
for name,rows in G.items():
    ok=sum(1 for _,x in rows if x.get("ok"))
    v=[y for _,x in rows for y in (x.get("turn2_v2v_ms"),x.get("turn3_v2v_ms")) if y is not None]
    b=[y for _,x in rows for y in (x.get("bargein1_from_speech_onset_ms"),x.get("bargein2_from_speech_onset_ms")) if y is not None]
    fb=sum((x.get("post_turn3_false_bargeins") or 0) for _,x in rows)
    fails=[(k,[kk for kk in ("lag_tracks_handoff_t3","turn3_stt_text","turn2_stt_text") if not x.get(kk)], x.get("acoustic_interrupted_count"), x.get("post_turn3_echo_stt_texts")) for k,x in rows if not x.get("ok")]
    out[name]=dict(n=len(rows),ok=ok,v2v_n=len(v),v2v_p50=pct(v,.5),v2v_p90=pct(v,.9),v2v_max=max(v) if v else None,over1s=sum(1 for y in v if y>=1000),bargein_p50=pct(b,.5),bargein_max=max(b) if b else None,post_t3_false=fb,fails=fails)
    print(name,{k:v for k,v in out[name].items()})
json.dump(out,open("docs/voice/probe-runs/cycle912_summary.json","w"),indent=1,default=str)
