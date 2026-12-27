p="server/whisper_loop/echo_cancel.py"; s=open(p).read()
anchor='''            if not np.all(np.isfinite(e)):
                e = np.nan_to_num(e, nan=0.0, posinf=32767.0, neginf=-32768.0)
            if _erle_on:'''
assert s.count(anchor)==1
add='''            if "vs_dt_rms" not in md:  # cycle 861: why no dt stamp this frame (trace-only diagnostic)
                if corr_hit:
                    md["vs_dt_why"] = "corr"
                elif self._level_erl is None:
                    md["vs_dt_why"] = "noerl"
                elif not (self.res_rho is None or self.last_lag is not None or len(self.mic_hist) < self.H):
                    md["vs_dt_why"] = "nolag"
                elif level_hit:
                    md["vs_dt_why"] = "lvl"
                else:
                    md["vs_dt_why"] = "low"
'''
s=s.replace(anchor, add+anchor); open(p,"w").write(s)
p="server/pipecat/ws_server.py"; s=open(p).read()
a='''        self._dt_span_vals: list[int] = []  # cycle 858: per-frame dt_rms for the span (-1 = no value), capped
'''
assert a in s
s=s.replace(a,a+'''        self._dt_span_why: dict[str, int] = {}  # cycle 861: per-span tally of echo_cancel vs_dt_why reasons
''',1)
b='''                    if len(self._dt_span_vals) < _DT_SPAN_VALS_MAX:
                        self._dt_span_vals.append(-1 if dt_rms is None else int(round(dt_rms)))
'''
assert b in s
s=s.replace(b,b+'''                    if dt_rms is None:
                        _why = meta.get("vs_dt_why") if isinstance(meta, Mapping) else None
                        _wk = _why if isinstance(_why, str) else "nometa"
                        self._dt_span_why[_wk] = self._dt_span_why.get(_wk, 0) + 1
''',1)
c='''                _bargein_log("dt_span_vals " + ",".join(str(v) for v in self._dt_span_vals))
                self._dt_span_vals = []
'''
assert c in s
s=s.replace(c,c+'''                _bargein_log("dt_span_why " + (",".join(f"{k}={v}" for k, v in sorted(self._dt_span_why.items())) or "none"))
                self._dt_span_why = {}
''',1)
open(p,"w").write(s); print("patched")
