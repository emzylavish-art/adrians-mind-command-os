import re,sys
p='scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py'
s=open(p).read()
a="""    dl_drops = 0
    ul_drops = 0
"""
assert s.count(a)==1
s=s.replace(a,a+"""    # Cycle 839: turn-3 uplink gap instrumentation (simulated-loss run vs real send stall).
    t3_drop_run = 0
    t3_max_drop_run = 0
    t3_last_send_pc = None
    t3_max_send_gap_ms = 0.0
""")
b="""                    if _loss():
                        ul_drops += 1
                    else:
"""
assert s.count(b)==1
s=s.replace(b,"""                    _t3_live = c3_active and c3_done_t is None
                    if _loss():
                        ul_drops += 1
                        if _t3_live:
                            t3_drop_run += 1
                            t3_max_drop_run = max(t3_max_drop_run, t3_drop_run)
                    else:
                        t3_drop_run = 0
""")
c="""                        try:
                            await ws.send(pkt)
                        except websockets.ConnectionClosed:
                            ws_closed = True
                            break
"""
assert s.count(c)>=1
i=s.index(c, s.index('t3_drop_run = 0\n                        ul_seq'))
s=s[:i]+c+"""                        if c3_active and c3_done_t is None:
                            _pc = time.perf_counter()
                            if t3_last_send_pc is not None:
                                t3_max_send_gap_ms = max(t3_max_send_gap_ms, (_pc - t3_last_send_pc) * 1000.0)
                            t3_last_send_pc = _pc
"""+s[i+len(c):]
d='''        "ul_drops": ul_drops,
'''
assert s.count(d)==1
s=s.replace(d,d+'''        "t3_ul_max_drop_run_chunks": t3_max_drop_run,
        "t3_ul_max_drop_run_ms": round(t3_max_drop_run * chunk_samples * 1000.0 / wire_sr, 1),
        "t3_ul_max_send_gap_ms": round(t3_max_send_gap_ms, 1),
''')
if not re.search(r'^import time', s, re.M) and 'import time' not in s:
    s='import time\n'+s
open(p,'w').write(s)
print('ok')
