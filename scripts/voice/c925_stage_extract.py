"""Cycle 925: per-turn stage latencies from wall-clock log prefixes: VADTRACE stop -> STT turn -> first tts_first_audio.
Usage: c925_stage_extract.py label=glob [label=glob ...]"""
import re,sys,glob
from datetime import datetime
ts=re.compile(r"^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+)")
def t(l):
    m=ts.match(l); return datetime.strptime(m.group(1),"%Y-%m-%d %H:%M:%S.%f").timestamp() if m else None
def pct(v,p):
    if not v: return None
    v=sorted(v); k=(len(v)-1)*p; f=int(k); c=min(f+1,len(v)-1); return round(v[f]+(v[c]-v[f])*(k-f))
for spec in sys.argv[1:]:
    label,g=spec.split("=",1); s2t=[]; s2a=[]; t2a=[]; hits=0
    for f in sorted(glob.glob(g)):
        stop=stt=None
        for l in open(f,errors="replace"):
            if "VS-VADTRACE stop" in l: stop=t(l); stt=None
            elif "VS-STT spec hit" in l: hits+=1
            elif "VS-STT turn" in l and stop is not None and stt is None:
                stt=t(l); s2t.append((stt-stop)*1000)
            elif "VS-STAGE tts_first_audio" in l and stt is not None:
                a=t(l); s2a.append((a-stop)*1000); t2a.append((a-stt)*1000); stop=stt=None
    if not s2t: continue
    print(f"{label}: n_stt={len(s2t)} n_audio={len(s2a)} spec_hits={hits} | VADstop->STT p50 {pct(s2t,.5)} p90 {pct(s2t,.9)} | STT->firstAudio p50 {pct(t2a,.5)} p90 {pct(t2a,.9)} | VADstop->firstAudio p50 {pct(s2a,.5)} p90 {pct(s2a,.9)} max {round(max(s2a)) if s2a else None} over1s {sum(x>1000 for x in s2a)}")
