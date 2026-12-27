import re,sys
p="server/pipecat/ws_server.py"; s=open(p).read()
a="""        self._dt_span: list[float] = [0.0, 0.0, 0.0, 0.0]  # frames, max_rms, strong frames, max streak
"""
assert a in s
s=s.replace(a,a+"""        self._dt_span_vals: list[int] = []  # cycle 858: per-frame dt_rms for the span (-1 = no value), capped
""",1)
b="""                        if dt_rms >= self.fast_dt_min_rms:
                            sp[2] += 1
"""
assert b in s
s=s.replace(b,b+"""                    if len(self._dt_span_vals) < _DT_SPAN_VALS_MAX:
                        self._dt_span_vals.append(-1 if dt_rms is None else int(round(dt_rms)))
""",1)
c="""                _bargein_log(f"dt_span frames={sp[0]:.0f} max_rms={sp[1]:.0f} strong={sp[2]:.0f} max_streak={sp[3]:.0f} need={self.fast_dt_frames} min_rms={self.fast_dt_min_rms:.0f}")
                self._dt_span = [0.0, 0.0, 0.0, 0.0]
"""
assert c in s
s=s.replace(c,c+"""                _bargein_log("dt_span_vals " + ",".join(str(v) for v in self._dt_span_vals))
                self._dt_span_vals = []
""",1)
d="def _parse_nonneg_float_env_c835("
s=s.replace(d,"_DT_SPAN_VALS_MAX = 400  # cycle 858: cap on per-frame dt_rms values logged per speaking span\n\n\n"+d,1)
open(p,"w").write(s); print("patched")
