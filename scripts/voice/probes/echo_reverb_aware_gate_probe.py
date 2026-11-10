# Cycle 079: correlation gate against a reverb-aware reference, offline, SIMULATED reverberant echo + double-talk.
# Same mixes as echo_doubletalk_reverb_probe.py. The echo path h is estimated causally by a Wiener fit
# (Welch cross-spectrum / auto-spectrum, 1 s FFT) on the first TRAIN seconds of the mix only; frames are scored
# only after the training span. The gate then correlates the mic with ref*h_est instead of the raw ref.
import pickle, json, time, numpy as np
D = pickle.load(open('/tmp/ecdbg.pkl', 'rb'))
mic = np.concatenate([d[0] for d in D]).astype(float); ref = np.concatenate([d[1] for d in D]).astype(float)
G, DLY = 0.2512, 960
refd = np.concatenate([np.zeros(DLY), ref[:-DLY]]); user = mic - G * refd
def ir(rt60):
    if rt60 <= 0: return np.array([1.0])
    n = int(16000 * rt60); t = np.arange(n) / 16000.0
    tail = np.random.default_rng(77).normal(0, 1, n) * 10 ** (-3 * t / rt60); tail[0] = 0
    tail *= 0.7 / np.sqrt((tail ** 2).sum()); tail[0] = 0.7; return tail / np.sqrt((tail ** 2).sum())
fe = lambda x: np.array([(x[i*320:(i+1)*320]**2).sum() for i in range(len(x)//320)])
def wiener(m, r, end, nfft=16384, hop=4096, taps=9600):
    Sxy = np.zeros(nfft//2+1, complex); Sxx = np.zeros(nfft//2+1); w = np.hanning(nfft)
    for s in range(0, end - nfft, hop):
        X = np.fft.rfft(w*r[s:s+nfft]); Y = np.fft.rfft(w*m[s:s+nfft]); Sxy += Y*np.conj(X); Sxx += abs(X)**2
    h = np.fft.irfft(Sxy/(Sxx+1e-3*Sxx.max()+1e-9), nfft)[:taps]; return h
def gate(m, rr, th, start, L=3200, H=6400):
    N = len(m)//320; g = np.zeros(N, bool)
    for n in range(start, N):
        a, b = n*320, (n+1)*320; mf = m[a:b]
        if (ref[max(0, b-L-320):b]**2).sum() > 1e6 and mf@mf > 320*100**2 and b-H-L >= 0:
            mh = m[b-H:b]; best = (0, 0)
            for lag in range(0, L+1, 16):
                x = rr[b-H-lag:b-lag]; c = abs(mh@x)/(np.sqrt((mh@mh)*(x@x))+1e-9)
                if c > best[0]: best = (c, lag)
            rc = rr[a-best[1]:b-best[1]]; g[n] = abs(mf@rc)/(np.sqrt((mf@mf)*(rc@rc))+1e-9) > th
    return g
ue, re_ = fe(user), fe(refd); W = 100
us = int(np.argmax(np.convolve(ue, np.ones(W), 'valid'))); rs = int(np.argmax(np.convolve(re_, np.ones(W), 'valid')))
user_dt = np.roll(user, (rs-us)*320)
import os; TRAIN = float(os.environ.get("VS_PROBE_TRAIN_S", "4")); tr = int(TRAIN*16000); start = tr//320
out = {"note": "SIMULATED echo and double-talk; audio from real models (cycle-072 dump); Wiener echo-path fit on first %.0f s only, scoring after it" % TRAIN, "rows": []}
for rt in (0.0, 0.4, 0.8):
    echo = G*np.convolve(refd, ir(rt))[:len(refd)]
    for mode, u in (("orig", user), ("doubletalk", user_dt)):
        m = u + echo; E, U = fe(echo), fe(u)
        eo = (E > 320*100**2) & (U < 0.01*E); ud = (U > E) & (E > 320*100**2) & (U > 320*100**2)
        eo[:start] = False; ud[:start] = False
        h = wiener(m, ref, tr); rr_w = np.convolve(ref, h)[:len(ref)]
        for refmode, rr in (("raw", ref), ("wiener", rr_w)):
            for th in (0.6, 0.7, 0.85):
                t = time.time(); g = gate(m, rr, th, start); n = len(g)
                f = lambda mask: round(float(g[mask[:n]].mean()), 3) if mask[:n].any() else None
                row = {"rt60_ms": int(rt*1000), "mix": mode, "ref": refmode, "rho": th, "echo_only_n": int(eo[:n].sum()), "echo_only_gated": f(eo),
                       "user_dom_n": int(ud[:n].sum()), "user_dom_gated": f(ud), "ms_per_frame": round((time.time()-t)/max(1, n-start)*1000, 2)}
                out["rows"].append(row); print(row, flush=True)
json.dump(out, open('probe-results/echo_reverb_aware_gate_probe_train%gs.json' % TRAIN, 'w'), indent=1)
