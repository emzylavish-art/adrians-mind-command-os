p="server/whisper_loop/echo_cancel.py"; s=open(p).read()
a="""        use_lag = lag
        if best >= 0.25:
            if self.last_lag is None:"""
assert s.count(a)==1
s=s.replace(a,"""        _prev_lag_c863 = self.last_lag
"""+a,1)
b="""        rc = r[L - use_lag + H - n:L - use_lag + H]
        m_e = float(mic @ mic)"""
assert s.count(b)==1
s=s.replace(b,"""        if self.lag_trace and self.last_lag != _prev_lag_c863 and (
                _prev_lag_c863 is None or self.last_lag is None
                or abs(self.last_lag - _prev_lag_c863) > int(round(0.040 * SR))):
            # cycle 863: opt-in (VS_EC_LAG_TRACE=1) log of committed lag jumps > 40 ms
            _f = "na" if _prev_lag_c863 is None else f"{_prev_lag_c863 * 1000.0 / SR:.0f}"
            _t = "na" if self.last_lag is None else f"{self.last_lag * 1000.0 / SR:.0f}"
            _lag_trace_log(f"VS-ECHOLAG jump from_ms={_f} to_ms={_t} best={best:.2f} erl={'none' if self._level_erl is None else 'set'} dt={int(bool(dt_active))} blocked={self.lag_jumps_blocked}")
"""+b,1)
c="        self.corr_gated = 0; self.last_lag = None\n"
assert s.count(c)==1
s=s.replace(c,c+"        self.lag_trace = os.environ.get(\"VS_EC_LAG_TRACE\", \"\").strip() == \"1\"  # cycle 863\n",1)
if "def _lag_trace_log(" not in s:
    i=s.index("\nclass ")
    s=s[:i]+'''

def _lag_trace_log(msg: str) -> None:  # cycle 863
    try:
        from loguru import logger
        logger.debug(msg)
    except Exception:
        print(msg, flush=True)
'''+s[i:]
if "\nimport os" not in s and not s.startswith("import os"):
    s="import os\n"+s if not s.startswith('"""') else s.replace('"""\n',"\"\"\"\nimport os\n",1) if False else s
open(p,"w").write(s); print("patched", "import os" in s)
