p='server/whisper_loop/vad_trace.py'; s=open(p).read()
a='''            return st

    TracedVAD'''
assert a in s
s=s.replace(a,'''            # Cycle 840: while QUIET, summarize every QUIET_EVERY windows so a lost turn shows
            # whether Silero got frames at all and how high confidence/volume reached.
            if st == VADState.QUIET:
                self.vs_quiet_n = getattr(self, "vs_quiet_n", 0) + (len(self.vs_trace) - n0 if len(self.vs_trace) < TRACE_LEN else max(1, len(self.vs_trace) - n0))
                if self.vs_quiet_n >= QUIET_EVERY:
                    rows = list(self.vs_trace)[-QUIET_EVERY:]
                    mc = max((c for _, c, _v in rows), default=0.0)
                    mv = max((v for _, _c, v in rows), default=0.0)
                    logger.debug(f"VS-VADTRACE quiet windows={self.vs_quiet_n} max_conf={mc:.2f} max_vol={mv:.2f} span_ms={(rows[-1][0] - rows[0][0]) * 1000.0 if rows else 0:.0f}")
                    self.vs_quiet_n = 0
            else:
                self.vs_quiet_n = 0
            return st

    TracedVAD''')
s=s.replace('TRACE_LEN = 40\n','TRACE_LEN = 40\nQUIET_EVERY = 31  # about 1 s of 32 ms windows\n',1)
open(p,'w').write(s); print('ok')
