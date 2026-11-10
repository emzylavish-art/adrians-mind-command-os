# Offline double-talk check of the correlation echo gate under SIMULATED reverberant echo (cycle 078).
# Input: /tmp/ecdbg.pkl (cycle-072 live run_file dump: mic = user + 0.2512*ref delayed 60 ms, ref = playback).
# User speech is recovered from the dump, then remixed with (a) reverberant echo built like loop.py's
# VS_SIM_ECHO_RT60_MS and (b) the user audio time-shifted onto playback so real double-talk frames exist.
# Ground-truth labels come from the known components. Echo and double-talk are simulated; audio is from real models.
import pickle, json, sys, time, numpy as np
D = pickle.load(open('/tmp/ecdbg.pkl', 'rb'))
mic = np.concatenate([d[0] for d in D]).astype(float); ref = np.concatenate([d[1] for d in D]).astype(float)
G, DLY = 0.2512, 960
refd = np.concatenate([np.zeros(DLY), ref[:-DLY]])
user = mic - G * refd
def ir(rt60):
    if rt60 <= 0: return np.array([1.0])
    n = int(16000 * rt60); t = np.arange(n) / 16000.0
    tail = np.random.default_rng(77).normal(0, 1, n) * 10 ** (-3 * t / rt60); tail[0] = 0
    tail *= 0.7 / np.sqrt((tail ** 2).sum()); tail[0] = 0.7; return tail / np.sqrt((tail ** 2).sum())
def gate_frames(m, th, L=3200, H=6400):
    N = len(m) // 320; g = np.zeros(N, bool)
    for n in range(N):
        a, b = n * 320, (n + 1) * 320; mf = m[a:b]
        if (ref[max(0, b - L - 320):b] ** 2).sum() > 1e6 and mf @ mf > 320 * 100 ** 2 and b - H - L >= 0:
            mh = m[b - H:b]; best = (0, 0)
            for lag in range(0, L + 1, 16):
                rr = ref[b - H - lag:b - lag]; c = abs(mh @ rr) / (np.sqrt((mh @ mh) * (rr @ rr)) + 1e-9)
                if c > best[0]: best = (c, lag)
            lag = best[1]; rc = ref[a - lag:b - lag]
            g[n] = abs(mf @ rc) / (np.sqrt((mf @ mf) * (rc @ rc)) + 1e-9) > th
    return g
# shift user speech so its loudest 2 s lands inside the busiest playback stretch
fe = lambda x: np.array([(x[i*320:(i+1)*320]**2).sum() for i in range(len(x)//320)])
ue, re_ = fe(user), fe(refd); W = 100
us = int(np.argmax(np.convolve(ue, np.ones(W), 'valid'))); rs = int(np.argmax(np.convolve(re_, np.ones(W), 'valid')))
shift = (rs - us) * 320; user_dt = np.roll(user, shift)
out = {"note": "SIMULATED echo and double-talk; audio from real models (cycle-072 dump)", "frames": len(mic)//320, "shift_frames": rs-us, "rows": []}
for rt in (0.0, 0.4):
    echo = G * np.convolve(refd, ir(rt))[:len(refd)]
    for mode, u in (("orig", user), ("doubletalk", user_dt)):
        m = u + echo; E, U = fe(echo), fe(u)
        eo = (E > 320 * 100 ** 2) & (U < 0.01 * E); ud = (U > E) & (E > 320 * 100 ** 2) & (U > 320 * 100 ** 2)
        for th in (0.5, 0.6, 0.7, 0.85):
            t = time.time(); g = gate_frames(m, th); n = len(g)
            row = {"rt60_ms": int(rt*1000), "mix": mode, "rho": th, "echo_only_n": int(eo[:n].sum()), "echo_only_gated": round(float(g[eo[:n]].mean()) if eo[:n].any() else float('nan'), 3),
                   "user_dom_n": int(ud[:n].sum()), "user_dom_gated": round(float(g[ud[:n]].mean()) if ud[:n].any() else float('nan'), 3), "ms_per_frame": round((time.time()-t)/n*1000, 2)}
            out["rows"].append(row); print(row, flush=True)
json.dump(out, open('probe-results/echo_doubletalk_reverb_probe.json', 'w'), indent=1)
