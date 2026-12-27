p='server/whisper_loop/vad_trace.py'; s=open(p).read()
old_start=s.index('                self.vs_quiet_n = getattr(self, "vs_quiet_n", 0) +')
old_end=s.index('\n', old_start)
s=s[:old_start]+'                self.vs_quiet_n = getattr(self, "vs_quiet_n", 0) + (self.vs_win - w0)'+s[old_end:]
s=s.replace('            n0 = len(self.vs_trace)\n','            n0 = len(self.vs_trace)\n            w0 = self.vs_win\n',1)
s=s.replace('            self.vs_stops = 0\n','            self.vs_stops = 0\n            self.vs_win = 0\n',1)
s=s.replace('            self.vs_trace.append((time.perf_counter(), self.vs_last_conf, fv))\n','            self.vs_trace.append((time.perf_counter(), self.vs_last_conf, fv))\n            self.vs_win += 1\n',1)
assert s.count('self.vs_win')>=4
open(p,'w').write(s); print('ok')
