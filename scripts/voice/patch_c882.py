import re
p = "server/whisper_loop/vad_boost.py"
s = open(p).read()
assert "_vs_cf" not in s
s = s.replace('''        _boost_log(f"early_start frames={eff}/{normal_start} n={stats['early_starts']}")
    return st
''', '''        _boost_log(f"early_start frames={eff}/{normal_start} n={stats['early_starts']}")
        vad._vs_cf = [normal_start - eff, normal_start, eff]  # cycle 882: frames the baseline still needed
    return st


def _cf_track(vad, st) -> None:
    """Cycle 882: counterfactual credit for an early start. pipecat moves SPEAKING -> STOPPING on the first
    non-speech frame, and a baseline STARTING run resets to QUIET on that same frame. So if the state stays
    SPEAKING for the (normal - eff) frames after the early start, the baseline would also have started
    (latency gain only); if it leaves SPEAKING first, the baseline start attempt would have reset (rescue).
    Caveat: frames after the window use the normal threshold, which the in-window baseline would not."""
    from pipecat.audio.vad.vad_analyzer import VADState

    cf = getattr(vad, "_vs_cf", None)
    if cf is None:
        return
    if st == VADState.SPEAKING:
        cf[0] -= 1
        if cf[0] <= 0:
            vad._vs_cf = None
            stats["early_start_latency_only"] = stats.get("early_start_latency_only", 0) + 1
            _boost_log(f"early_start_cf baseline_would_start=1 frames_saved={cf[1] - cf[2]} n={stats['early_start_latency_only']}")
    else:
        vad._vs_cf = None
        stats["early_start_rescues"] = stats.get("early_start_rescues", 0) + 1
        _boost_log(f"early_start_cf baseline_would_start=0 rescue short_by={cf[0]} n={stats['early_start_rescues']}")
''')
s = s.replace('''        def _run_analyzer(self, buffer: bytes):
            p = self._params''', '''        def _run_analyzer(self, buffer: bytes):
            pending = getattr(self, "_vs_cf", None) is not None
            st = self._vs_run(buffer)
            if pending:
                _cf_track(self, st)
            return st

        def _vs_run(self, buffer: bytes):
            p = self._params''')
assert s.count("_cf_track(self, st)") == 1 and "def _vs_run" in s
open(p, "w").write(s)
print("patched")
