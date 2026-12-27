import json,glob,statistics as s
v=[];b=[];b2=[];rows=[];ok=0;n=0;pf=0
for f in sorted(glob.glob('/tmp/c838_*_r*.json')):
  d=json.load(open(f));c=d['cases'][0];n+=1;ok+=c['ok']
  for k in ('turn2_v2v_ms','turn3_v2v_ms'):
    if c.get(k) is not None: v.append(c[k])
  for k in ('bargein1_from_speech_onset_ms','bargein2_from_speech_onset_ms'):
    if c.get(k) is not None: b.append(c[k])
  b2.append((c.get('bargein2_from_speech_onset_ms'),c['ok']))
  pf+=c.get('post_turn3_false_bargeins',0)
  if not c['ok']: rows.append((f,c.get('turn3_stt_text'),c.get('turn3_extra_stt_texts'),c.get('turn3_v2v_ms'),c.get('bargein2_from_speech_onset_ms')))
print('ok',ok,'/',n,'v2v n',len(v),'p50',round(s.median(v),1),'max',max(v),'>1s',sum(x>1000 for x in v),'>1s_excl_fail', sum(x>1000 for x in v)-sum(1 for r in rows if r[3] and r[3]>1000))
print('barge n',len(b),'p50',round(s.median(b),1),'max',max(b),'post_t3_false',pf)
print('b2>=380 ok', sorted([round(x) for x,o in b2 if x and x>=380 and o]), 'fail b2', [round(x) for x,o in b2 if not o])
print(rows)
