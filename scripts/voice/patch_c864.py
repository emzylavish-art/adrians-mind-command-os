p="server/pipecat/ws_server.py"; s=open(p).read()
# 1) init fields
a='''        self.fast_dt_peak_min: float = float(_parse_nonneg_float_env_c835("VS_ACOUSTIC_FAST_DT_PEAK_MIN", 0.0))\n'''
assert s.count(a)==1
s=s.replace(a,a+'''        # cycle 864 (opt-in, default off): hold a VAD barge-in that has no dt history at all when the bot (re)started
        # speaking less than this many ms ago (echo of a fresh TTS onset; real dt_n=0 barge-ins came 693-1365 ms in).
        self.vad_empty_dt_restart_ms: float = float(_parse_nonneg_float_env_c835("VS_ACOUSTIC_VAD_EMPTY_DT_RESTART_MS", 0.0))
        self.vad_empty_dt_suppressed: int = 0
        self._bot_start_t: float | None = None\n''',1)
# 2) track bot start
b='''        if isinstance(frame, (InterruptionFrame, CancelFrame, EndFrame)):
            self.monitor.mark_interrupted(getattr(frame, "id", 0) or 0)
            self.reset()
            await self.push_frame(frame, direction)
            return
        if direction == FrameDirection.DOWNSTREAM and self.monitor.speaking:'''
assert s.count(b)==1
s=s.replace(b,b.replace('''        if direction == FrameDirection.DOWNSTREAM and self.monitor.speaking:''','''        if isinstance(frame, BotStartedSpeakingFrame):  # cycle 864: last bot (re)start time
            self._bot_start_t = time.perf_counter()
        if direction == FrameDirection.DOWNSTREAM and self.monitor.speaking:'''),1)
# 3) gate + log
c='''                self._dt_streak = 0
                self._dt_misses = 0
                self._dt_consec_hits = 0
                self._dt_onset_grace_used = False
                self.bargeins += 1'''
assert s.count(c)==1
s=s.replace(c,'''                _since_bot_ms = None if self._bot_start_t is None else (time.perf_counter() - self._bot_start_t) * 1000.0
                if (self.vad_empty_dt_restart_ms > 0.0 and peak is None and not self._dt_hist
                        and _since_bot_ms is not None and _since_bot_ms < self.vad_empty_dt_restart_ms):
                    self.vad_empty_dt_suppressed += 1
                    _bargein_log(f"vad_empty_dt_suppressed since_bot_ms={_since_bot_ms:.0f} max={self.vad_empty_dt_restart_ms:.0f}")
                    await self.push_frame(frame, direction)
                    return
'''+c,1)
d='''dt_age_ms={'na' if _age is None else f'{_age:.0f}'}")
                await self.push_frame(inter, direction)'''
assert s.count(d)==1
s=s.replace(d,'''dt_age_ms={'na' if _age is None else f'{_age:.0f}'} since_bot_ms={'na' if _since_bot_ms is None else f'{_since_bot_ms:.0f}'}")
                await self.push_frame(inter, direction)''',1)
if "BotStartedSpeakingFrame" not in s.split("class AcousticBargeIn")[0]:
    s=s.replace("from pipecat.frames.frames import (", "from pipecat.frames.frames import (\n    BotStartedSpeakingFrame,",1)
open(p,"w").write(s); print("patched", "BotStartedSpeakingFrame," in s)
