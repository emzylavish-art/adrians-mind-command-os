"""Cycle 916: per-turn stage breakdown from VS_STAGE_LOG / VS-STT / VAD lines in probe .out logs (loguru wall clock, ms)."""
import re,sys,glob,statistics as s
from datetime import datetime
TS=re.compile(r'^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3})')
def t(line):
    m=TS.match(line); return datetime.strptime(m.group(1),'%Y-%m-%d %H:%M:%S.%f').timestamp()*1000 if m else None
def pct(v,p):
    v=sorted(v); k=(len(v)-1)*p; f=int(k); c=min(f+1,len(v)-1); return round(v[f]+(v[c]-v[f])*(k-f),1)
pat=sys.argv[1] if len(sys.argv)>1 else 'docs/voice/probe-runs/cycle915_*_off_r*.out'
st={k:[] for k in ("vadstop_to_stt","stt_ms_reported","stt_to_llm","llm_ttft","tok_to_clause","tts_first_audio","vadstop_to_first_audio")}
turns=0
for f in sorted(glob.glob(pat)):
    stop=None; cur=None
    for line in open(f,errors='replace'):
        tt=t(line)
        if tt is None: continue
        if 'User stopped speaking' in line: stop=tt
        elif 'VS-STT turn text=' in line:
            m=re.search(r'stt_ms=(\d+)',line); cur={'stop':stop,'stt':tt,'stt_ms':int(m.group(1)) if m else None}
        elif cur and 'VS-STAGE llm_start' in line and 'llm_start' not in cur: cur['llm_start']=tt
        elif cur and 'VS-STAGE llm_first_tok' in line and 'tok' not in cur: cur['tok']=tt
        elif cur and 'VS-STAGE llm_first_clause' in line and 'clause' not in cur: cur['clause']=tt
        elif cur and 'VS-STAGE tts_start' in line and 'tts_start' not in cur: cur['tts_start']=tt
        elif cur and 'VS-STAGE tts_first_audio' in line and 'audio' not in cur:
            cur['audio']=tt
            if all(k in cur for k in ('llm_start','tok','clause','tts_start')) and cur['stop']:
                turns+=1
                st["vadstop_to_stt"].append(cur['stt']-cur['stop']); st["stt_ms_reported"].append(cur['stt_ms'] or 0)
                st["stt_to_llm"].append(cur['llm_start']-cur['stt']); st["llm_ttft"].append(cur['tok']-cur['llm_start'])
                st["tok_to_clause"].append(cur['clause']-cur['tok']); st["tts_first_audio"].append(cur['audio']-cur['tts_start'])
                st["vadstop_to_first_audio"].append(cur['audio']-cur['stop'])
            cur=None
print("pattern",pat,"turns",turns)
for k,v in st.items():
    if v: print(f"  {k:24s} p50 {pct(v,.5):7.1f}  p90 {pct(v,.9):7.1f}  max {max(v):7.1f}")
