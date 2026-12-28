"""Cycle 889: opt-in dt_fast refractory window (VS_ACOUSTIC_DT_REFRACTORY_MS, default 0 = off).
c878/c885/c886 each had one run with two dt_fast emits ~80 ms apart on the same barge-in (inter=3):
a TTS chunk started just before the cut keeps double-talk frames flowing and re-arms the streak."""
p = "server/pipecat/ws_server.py"
s = open(p).read()
a = '        self.fast_dt_peak_min: float = float(_parse_nonneg_float_env_c835("VS_ACOUSTIC_FAST_DT_PEAK_MIN", 0.0))\n'
assert s.count(a) == 1
s = s.replace(a, a + '        # Cycle 889 (opt-in, default 0 = off): suppress a second dt_fast emit within this many ms of the last one.\n'
    '        self.fast_dt_refractory_ms: float = float(_parse_nonneg_float_env_c835("VS_ACOUSTIC_DT_REFRACTORY_MS", 0.0))\n'
    '        self.fast_dt_refractory_held: int = 0\n'
    '        self._last_dt_fast_t: float | None = None\n')
b = '''                    elif self._dt_streak >= self.fast_dt_frames:
                        self._dt_streak = 0
                        self._dt_consec_hits = 0
                        self._dt_onset_grace_used = False
                        self.bargeins += 1'''
assert s.count(b) == 1
s = s.replace(b, '''                    elif (
                        self._dt_streak >= self.fast_dt_frames
                        and self.fast_dt_refractory_ms > 0.0
                        and self._last_dt_fast_t is not None
                        and (time.perf_counter() - self._last_dt_fast_t) * 1000.0 < self.fast_dt_refractory_ms
                    ):
                        self._dt_streak = 0
                        self._dt_consec_hits = 0
                        self.fast_dt_refractory_held += 1
                        _bargein_log(f"fast_dt_refractory_held since_ms={(time.perf_counter() - self._last_dt_fast_t) * 1000.0:.0f} max={self.fast_dt_refractory_ms:.0f}")
''' + b + '''
                        self._last_dt_fast_t = time.perf_counter()''')
open(p, "w").write(s)
print("patched")
