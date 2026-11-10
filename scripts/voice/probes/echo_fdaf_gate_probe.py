# Cycle 080: correlation gate against an ADAPTIVE echo estimate, offline, SIMULATED reverberant echo + double-talk.
# Partitioned-block frequency-domain NLMS (block 320 = one 20 ms frame, FFT 640, P partitions covering TAIL ms),
# causal: each frame's echo estimate uses only past/current reference, and the filter updates after the frame is scored.
# Adaptation freezes on a Geigel double-talk test (mic peak > 0.5x recent reference peak). A first version froze on
# mic > 4x predicted echo, which never let the empty filter start learning (all echo-only gating < 8%). Gate: corr(mic, y_hat) > rho.
# Same mixes as echo_doubletalk_reverb_probe.py. Echo and double-talk are simulated; audio is from real models.
import pickle, json, os, time, numpy as np
D = pickle.load(open('/tmp/ecdbg.pkl', 'rb'))
mic = np.concatenate([d[0] for d in D]).astype(float); ref = np.concatenate([d[1] for d in D]).astype(float)
G, DLY, B = 0.2512, 960, 320
refd = np.concatenate([np.zeros(DLY), ref[:-DLY]]); user = mic - G * refd
def ir(rt60):
    if rt60 <= 0: return np.array([1.0])
    n = int(16000 * rt60); t = np.arange(n) / 16000.0
    tail = np.random.default_rng(77).normal(0, 1, n) * 10 ** (-3 * t / rt60); tail[0] = 0
    tail *= 0.7 / np.sqrt((tail ** 2).sum()); tail[0] = 0.7; return tail / np.sqrt((tail ** 2).sum())
fe = lambda x: np.array([(x[i*B:(i+1)*B]**2).sum() for i in range(len(x)//B)])
def fdaf_gate(m, ths, tail_ms, mu=0.5, warm=50):
    P = int(np.ceil(tail_ms * 16 / B)); N = len(m)//B
    W = np.zeros((P, B+1), complex); X = np.zeros((P, B+1), complex); pw = np.full(B+1, 1e3)
    rho = np.zeros(N); prev = np.zeros(B)
    for n in range(N):
        a, b = n*B, (n+1)*B; r = ref[a:b]
        X = np.roll(X, 1, 0); X[0] = np.fft.rfft(np.concatenate([prev, r])); prev = r
        y = np.fft.irfft((W*X).sum(0))[B:]; mf = m[a:b]; e = mf - y
        if (ref[max(0, b-3520):b]**2).sum() > 1e6 and mf@mf > B*100**2 and n >= warm:
            rho[n] = abs(mf@y)/(np.sqrt((mf@mf)*(y@y))+1e-9)
        pw = 0.9*pw + 0.1*(abs(X[0])**2)
        if abs(mf).max() < 0.5*abs(ref[max(0, b-P*B):b]).max():  # Geigel double-talk hold
            E = np.fft.rfft(np.concatenate([np.zeros(B), e]))
            for p in range(P):
                g = np.fft.irfft(np.conj(X[p])*E/(P*pw+1e-6)); g[B:] = 0; W[p] += mu*np.fft.rfft(g)
    return {th: rho > th for th in ths}
ue, re_ = fe(user), fe(refd); Wn = 100
us = int(np.argmax(np.convolve(ue, np.ones(Wn), 'valid'))); rs = int(np.argmax(np.convolve(re_, np.ones(Wn), 'valid')))
user_dt = np.roll(user, (rs-us)*B); warm = 50
out = {"note": "SIMULATED echo and double-talk; audio from real models (cycle-072 dump); adaptive PB-FDAF echo estimate, scoring after 1 s warm-up", "rows": []}
for rt in (0.0, 0.4, 0.8):
    echo = G*np.convolve(refd, ir(rt))[:len(refd)]
    for mode, u in (("orig", user), ("doubletalk", user_dt)):
        m = u + echo; E, U = fe(echo), fe(u)
        eo = (E > B*100**2) & (U < 0.01*E); ud = (U > E) & (E > B*100**2) & (U > B*100**2); eo[:warm] = ud[:warm] = False
        for tail in (200, 500, 900):
            t = time.time(); gs = fdaf_gate(m, (0.6, 0.7, 0.85), tail, warm=warm); dt = (time.time()-t)/len(E)*1000
            for th, g in gs.items():
                n = len(g); f = lambda k: round(float(g[k[:n]].mean()), 3) if k[:n].any() else None
                row = {"rt60_ms": int(rt*1000), "mix": mode, "tail_ms": tail, "rho": th, "echo_only_n": int(eo[:n].sum()), "echo_only_gated": f(eo),
                       "user_dom_n": int(ud[:n].sum()), "user_dom_gated": f(ud), "ms_per_frame": round(dt, 2)}
                out["rows"].append(row); print(row, flush=True)
json.dump(out, open('probe-results/echo_fdaf_gate_probe.json', 'w'), indent=1)
