import re
p = "server/pipecat/ws_server.py"
s = open(p).read()
assert "_dt_span_whyseq" not in s
s = s.replace("""        self._dt_span_why: dict[str, int] = {}  # cycle 861: per-span tally of echo_cancel vs_dt_why reasons
""", """        self._dt_span_why: dict[str, int] = {}  # cycle 861: per-span tally of echo_cancel vs_dt_why reasons
        self._dt_span_whyseq: list[str] = []  # cycle 895: per-frame reason letters (trace-only), last _DT_WHYSEQ_TAIL logged
""", 1)
old_tally = """                        self._dt_span_why[_wk] = self._dt_span_why.get(_wk, 0) + 1
"""
assert s.count(old_tally) == 1
s = s.replace(old_tally, old_tally + """                    self._dt_span_whyseq.append(_dt_why_letter(dt_rms, meta, self.fast_dt_min_rms))
""", 1)
old_log = """                self._dt_span_why = {}
"""
assert s.count(old_log) == 1
s = s.replace(old_log, old_log + """                _bargein_log("dt_span_whytail " + ("".join(self._dt_span_whyseq[-_DT_WHYSEQ_TAIL:]) or "none"))
                self._dt_span_whyseq = []
""", 1)
helper = '''

_DT_WHYSEQ_TAIL = 60
_DT_WHY_LETTERS = {"corr": "c", "noerl": "n", "nolag": "g", "lvl": "l", "low": "w"}


def _dt_why_letter(dt_rms, meta, min_rms):
    """Cycle 895: one letter per frame for the dt trace: '#' stamped >= min_rms, '+' stamped below it,
    else the echo_cancel vs_dt_why reason (c corr, n noerl, g nolag, l lvl, w low, m no meta/unknown)."""
    if dt_rms is not None:
        return "#" if dt_rms >= min_rms else "+"
    why = meta.get("vs_dt_why") if isinstance(meta, Mapping) else None
    return _DT_WHY_LETTERS.get(why, "m") if isinstance(why, str) else "m"
'''
m = re.search(r"\n_DT_SPAN_VALS_MAX\s*=.*\n", s)
assert m, "no _DT_SPAN_VALS_MAX"
s = s[:m.end()] + helper + s[m.end():]
open(p, "w").write(s)
print("patched")
