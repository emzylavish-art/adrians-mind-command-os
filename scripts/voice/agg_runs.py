import json,glob,statistics as s,sys
pat=sys.argv[1]
v=[];b=[];ok=0;n=0;pf=0;rows=[]
for f in sorted(glob.glob(pat)):
  c=json.load(open(f))['cases'][0];n+=1;ok+=c['ok'];pf+=c.get('post_turn3_false_bargeins',0)
  v+=[c[k] for k in ('turn2_v2v_ms','turn3_v2v_ms') if c.get(k) is not None]
  b+=[c[k] for k in ('bargein1_from_speech_onset_ms','bargein2_from_speech_onset_ms') if c.get(k) is not None]
  if not c['ok']: rows.append((f.split('/')[-1],c['seed'],c['turn3_stt_text'],c['turn3_extra_stt_texts'],c['turn3_v2v_ms'],c['post_turn3_false_bargeins'],c['post_turn3_echo_stt_texts']))
print('ok',ok,'/',n,'v2v n',len(v),'p50',round(s.median(v),1),'max',round(max(v),1),'>1s',sum(x>1000 for x in v))
print('barge n',len(b),'p50',round(s.median(b),1),'max',round(max(b),1),'post_t3_false',pf)
for r in rows: print(' FAIL',r)
