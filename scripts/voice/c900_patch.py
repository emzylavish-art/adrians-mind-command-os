p = "scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py"
s = open(p).read()
old_live = """                        if ll is not None and phase == 3 and t3_first_audio_t is not None and not t3_tts_end:
                            lag_t3_reply.append(round(ll / 16.0, 1))
"""
assert s.count(old_live) == 1
s = s.replace(old_live, "", 1)
s = s.replace("""    lag_t3_reply: list[float] = []  # cycle 899: EC lag (ms) while the Turn-3 reply streams (first audio .. tts.end)
""", """    lag_t3_reply: list[float] = []  # cycle 900: EC lag (ms) while the Turn-3 reply plays out (post-hoc from lag_trace)
    t_base_c900: float | None = None
""", 1)
a = """                t_base = time.perf_counter()
"""
assert s.count(a) == 1
s = s.replace(a, a + """                t_base_c900 = t_base
""", 1)
anchor = """    final_net = net
"""
assert s.count(anchor) == 1
s = s.replace(anchor, anchor + """    # cycle 900: tts.end arrives right after first audio (server outpaces real time), so c899's live window was
    # 0-1 samples. Window = Turn-3 first audio .. + playout duration (PCM16 at wire_sr) - 200 ms tail.
    if t_base_c900 is not None and t3_first_audio_t is not None and t3_audio_bytes > 0:
        _w0 = t3_first_audio_t - t_base_c900
        _w1 = _w0 + t3_audio_bytes / 2.0 / wire_sr - 0.2
        lag_t3_reply = [lv for tt, _n, lv in lag_trace if lv is not None and _w0 <= tt <= _w1]
""", 1)
open(p, "w").write(s)
print("ok")
