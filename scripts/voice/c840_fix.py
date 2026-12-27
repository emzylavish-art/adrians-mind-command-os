p='server/whisper_loop/vad_trace.py'; s=open(p).read()
a='''            c = float(super().voice_confidence(buffer))
            self.vs_last_conf = c
            return c'''
assert a in s
s=s.replace(a,'''            c = super().voice_confidence(buffer)
            try:
                self.vs_last_conf = float(np.asarray(c, dtype=float).reshape(-1)[0])
            except Exception:  # noqa: BLE001
                self.vs_last_conf = float("nan")
            return c''')
b='''            v = float(super()._get_smoothed_volume(audio))
            self.vs_trace.append((time.perf_counter(), self.vs_last_conf, v))
            return v'''
assert b in s
s=s.replace(b,'''            v = super()._get_smoothed_volume(audio)
            try:
                fv = float(np.asarray(v, dtype=float).reshape(-1)[0])
            except Exception:  # noqa: BLE001
                fv = float("nan")
            self.vs_trace.append((time.perf_counter(), self.vs_last_conf, fv))
            return v''')
s=s.replace('import time\n','import time\n\nimport numpy as np\n',1)
open(p,'w').write(s); print('ok')
