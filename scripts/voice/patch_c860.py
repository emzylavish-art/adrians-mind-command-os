p="server/pipecat/ws_server.py"; s=open(p).read()
old='''    "VS_VAD_STOP_SECS": "0.3",
})'''
new='''    "VS_VAD_STOP_SECS": "0.3",
    # cycle 860: c852-c857 barge-in combo promoted to hands-free defaults (2 consecutive fresh-seed 48/48 batches, c856/c857)
    "VS_VAD_BOOST_STOP_SECS": "0.4",
    "VS_VAD_BOOST_START_GRACE": "1",
    "VS_ACOUSTIC_VAD_MIN_DT_RMS": "4000",
    "VS_ACOUSTIC_VAD_STALE_DT_MS": "500",
    "VS_ACOUSTIC_FAST_DT_PEAK_MIN": "5400",
})'''
assert s.count(old)==1; open(p,"w").write(s.replace(old,new)); print("patched")
