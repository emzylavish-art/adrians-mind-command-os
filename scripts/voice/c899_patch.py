p = "scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py"
s = open(p).read()
assert "lag_t3_reply" not in s
a = """    lag_t2_reply: list[float] = []  # cycle 898: EC lag (ms) sampled while the post-handoff Turn-2 reply plays
"""
assert s.count(a) == 1
s = s.replace(a, a + """    lag_t3_reply: list[float] = []  # cycle 899: EC lag (ms) while the Turn-3 reply streams (first audio .. tts.end)
""", 1)
b = """                            lag_t2_reply.append(round(ll / 16.0, 1))
"""
assert s.count(b) == 1
s = s.replace(b, b + """                        if ll is not None and phase == 3 and t3_first_audio_t is not None and not t3_tts_end:
                            lag_t3_reply.append(round(ll / 16.0, 1))
""", 1)
c = """    lag_reply_ok = None
"""
assert s.count(c) == 1
s = s.replace(c, c + """    # cycle 899: the c898 Turn-2 window was EC convergence; the Turn-3 reply is converged and is the reply a stale
    # lag would actually affect (diagnostic, not a pass criterion yet).
    lag_t3_med = float(np.median(lag_t3_reply)) if lag_t3_reply else None
    lag_t3_ok = None
    if handoff_net is not None:
        lag_t3_ok = (lag_t3_med is not None and handoff_t is not None
                     and (lag_t3_med >= 120.0 if handoff_net == "3g" else lag_t3_med <= 110.0))
""", 1)
d = """        "lag_tracks_handoff_reply": lag_reply_ok,
"""
assert s.count(d) == 1
s = s.replace(d, d + """        "lag_t3_reply_median_ms": None if lag_t3_med is None else round(lag_t3_med, 1),
        "lag_t3_reply_n": len(lag_t3_reply),
        "lag_tracks_handoff_t3": lag_t3_ok,
""", 1)
open(p, "w").write(s)
print("ok")
