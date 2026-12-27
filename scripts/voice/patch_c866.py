import re,sys
p='/workspace/voice-stream/server/whisper_loop/echo_cancel.py'
s=open(p).read()
old='''            if not np.all(np.isfinite(e)):
                e = np.nan_to_num(e, nan=0.0, posinf=32767.0, neginf=-32768.0)
            if _erle_on:'''
assert s.count(old)==1
new='''            if not np.all(np.isfinite(e)):
                e = np.nan_to_num(e, nan=0.0, posinf=32767.0, neginf=-32768.0)
            # cycle 866: residual/mic energy ratio in dB per frame (diagnostic for echo vs near-end VAD emits)
            _rm = float(mic_f @ mic_f)
            if np.isfinite(_rm) and _rm > 1e4:
                _re = float(np.asarray(e, dtype=np.float64) @ np.asarray(e, dtype=np.float64))
                md["vs_res_db"] = float(10.0 * np.log10((_re + 1.0) / (_rm + 1.0)))
            if _erle_on:'''
s=s.replace(old,new); open(p,'w').write(s)
p='/workspace/voice-stream/server/pipecat/ws_server.py'
s=open(p).read()
old='''        self._dt_span_why: dict[str, int] = {}  # cycle 861: per-span tally of echo_cancel vs_dt_why reasons'''
assert s.count(old)==1
s=s.replace(old, old+'''
        self._res_db_hist: deque = deque(maxlen=15)  # cycle 866: last ~300 ms of echo_cancel vs_res_db while bot speaks''')
old='''                if dt_rms is not None:
                    self._dt_hist.append((time.perf_counter(), dt_rms))
                if self.dt_trace is not None:  # cycle 847'''
assert s.count(old)==1
s=s.replace(old,'''                if dt_rms is not None:
                    self._dt_hist.append((time.perf_counter(), dt_rms))
                _rdb = _to_finite_float(meta.get("vs_res_db")) if isinstance(meta, Mapping) else None
                if _rdb is not None:
                    self._res_db_hist.append(_rdb)
                if self.dt_trace is not None:  # cycle 847''')
old='''since_bot_ms={'na' if _since_bot_ms is None else f'{_since_bot_ms:.0f}'}")'''
assert s.count(old)>=1, s.count(old)
s=s.replace(old,'''since_bot_ms={'na' if _since_bot_ms is None else f'{_since_bot_ms:.0f}'} {self.res_db_summary()}")''')
old='''    def dt_hist_age_ms(self'''
assert s.count(old)==1
s=s.replace(old,'''    def res_db_summary(self) -> str:
        """cycle 866: residual/mic dB over the last ~15 frames before an emit (diagnostic only)."""
        h = list(self._res_db_hist)
        if not h:
            return "res_db_n=0"
        return f"res_db_n={len(h)} res_db_mean={sum(h)/len(h):.1f} res_db_max={max(h):.1f}"

'''+old)
open(p,'w').write(s); print("patched")
