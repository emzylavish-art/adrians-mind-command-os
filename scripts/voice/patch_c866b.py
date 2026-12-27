p='/workspace/voice-stream/server/pipecat/ws_server.py'
s=open(p).read()
old='''                _rdb = _to_finite_float(meta.get("vs_res_db")) if isinstance(meta, Mapping) else None
                if _rdb is not None:
                    self._res_db_hist.append(_rdb)
'''
assert s.count(old)==1; s=s.replace(old,'')
old='''            if isinstance(frame, VADUserStartedSpeakingFrame):'''
assert s.count(old)==1
s=s.replace(old,'''            if isinstance(frame, InputAudioRawFrame):  # cycle 866: res_db history independent of fast_dt
                _m866 = getattr(frame, "metadata", None)
                _rdb = _to_finite_float(_m866.get("vs_res_db")) if isinstance(_m866, Mapping) else None
                if _rdb is not None:
                    self._res_db_hist.append(_rdb)
'''+old)
open(p,'w').write(s); print('ok')
