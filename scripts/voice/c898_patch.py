p = "scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py"
s = open(p).read()
assert "lag_t2_reply" not in s
a = """    lag_trace: list[tuple[float, str, float | None]] = []
"""
assert s.count(a) == 1
s = s.replace(a, a + """    lag_t2_reply: list[float] = []  # cycle 898: EC lag (ms) sampled while the post-handoff Turn-2 reply plays
""", 1)
b = """                        lag_trace.append((round(now - t_base, 2), net, None if ll is None else round(ll / 16.0, 1)))
"""
assert s.count(b) == 1
s = s.replace(b, b + """                        if ll is not None and phase == 2 and handoff_t is not None and bargein2_inter_t is None:
                            lag_t2_reply.append(round(ll / 16.0, 1))
""", 1)
c = """        lag_ok = lag_ok and handoff_t is not None
"""
assert s.count(c) == 1
s = s.replace(c, c + """    # cycle 898 (diagnostic, not a pass criterion yet): same thresholds on the median lag held during the
    # post-handoff Turn-2 reply, so an end-of-playout weak-corr jump read at teardown does not decide it.
    lag_reply_med = float(np.median(lag_t2_reply)) if lag_t2_reply else None
    lag_reply_ok = None
    if handoff_net is not None:
        lag_reply_ok = (lag_reply_med is not None and handoff_t is not None
                        and (lag_reply_med >= 120.0 if handoff_net == "3g" else lag_reply_med <= 110.0))
""", 1)
d = """        "lag_tracks_handoff": lag_ok if handoff_net is not None else None,
"""
assert s.count(d) == 1
s = s.replace(d, d + """        "lag_t2_reply_median_ms": None if lag_reply_med is None else round(lag_reply_med, 1),
        "lag_t2_reply_n": len(lag_t2_reply),
        "lag_tracks_handoff_reply": lag_reply_ok,
""", 1)
open(p, "w").write(s)
print("ok")
