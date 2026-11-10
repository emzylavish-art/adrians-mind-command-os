# Cycle 081: echo LEVEL gate, offline, SIMULATED reverberant echo + double-talk (same mixes as cycle 078).
# Predicted echo energy per frame = ERL x a reverb-smoothed envelope of reference energy (peak-hold with decay TAU over
# the frames delayed by the estimated lag). ERL is learned causally as a slow running average of mic/ref energy
# ratio on frames passing a Geigel echo-only test. A frame is gated (treated as echo) while the reference is active
# unless its energy exceeds K x predicted echo. Also reports the OR with the cycle-075 raw correlation gate (rho 0.6).
# Echo and double-talk are simulated; audio is from real models.
import pickle, json, numpy as np
D = pickle.load(open('/tmp/ecdbg.pkl', 'rb'))
mic = np.concatenate([d[0] for d in D]).astype(float); ref = np.concatenate([d[1] for d in D]).astype(float)
G, DLY, B = 0.2512, 960, 320
refd = np.concatenate([np.zeros(DLY), ref[:-DLY]]); user = mic - G*refd
def ir(rt60):
    if rt60 <= 0: return np.array([1.0])
    n = int(16000*rt60); t = np.arange(n)/16000.0
    tail = np.random.default_rng(77).normal(0, 1, n)*10**(-3*t/rt60); tail[0] = 0
    tail *= 0.7/np.sqrt((tail**2).sum()); tail[0] = 0.7; return tail/np.sqrt((tail**2).sum())
fe = lambda x: np.array([(x[i*B:(i+1)*B]**2).sum() for i in range(len(x)//B)])
def corr_gate(m, th=0.6, L=3200, H=6400):
    N = len(m)//B; g = np.zeros(N, bool)
    for n in range(N):
        a, b = n*B, (n+1)*B; mf = m[a:b]
        if (ref[max(0, b-L-B):b]**2).sum() > 1e6 and mf@mf > B*100**2 and b-H-L >= 0:
            mh = m[b-H:b]; best = (0, 0)
            for lag in range(0, L+1, 16):
                x = ref[b-H-lag:b-lag]; c = abs(mh@x)/(np.sqrt((mh@mh)*(x@x))+1e-9)
                if c > best[0]: best = (c, lag)
            rc = ref[a-best[1]:b-best[1]]; g[n] = abs(mf@rc)/(np.sqrt((mf@mf)*(rc@rc))+1e-9) > th
    return g
def level_gate(m, K, tau_ms, lag_fr=3):
    R = fe(ref); M = fe(m); N = len(M); env = 0.0; erl = None; g = np.zeros(N, bool); dec = np.exp(-20.0/tau_ms)
    for n in range(N):
        r = R[n-lag_fr] if n >= lag_fr else 0.0; env = max(r, env*dec)
        active = env > 1e6/ B * 10  # reference recently loud
        if active and erl is not None and M[n] > B*100**2:
            g[n] = M[n] < K*erl*env
        a, b = n*B, (n+1)*B
        if r > 1e6 and abs(m[a:b]).max() < 0.5*abs(ref[max(0, a-lag_fr*B-3200):b]).max():  # Geigel echo-only
            ratio = M[n]/env; erl = ratio if erl is None else 0.95*erl + 0.05*ratio
    return g
ue, re_ = fe(user), fe(refd); Wn = 100
us = int(np.argmax(np.convolve(ue, np.ones(Wn), 'valid'))); rs = int(np.argmax(np.convolve(re_, np.ones(Wn), 'valid')))
user_dt = np.roll(user, (rs-us)*B)
out = {"note": "SIMULATED echo and double-talk; audio from real models (cycle-072 dump); level gate with causal ERL", "rows": []}
for rt in (0.0, 0.4, 0.8):
    echo = G*np.convolve(refd, ir(rt))[:len(refd)]
    for mode, u in (("orig", user), ("doubletalk", user_dt)):
        m = u + echo; E, U = fe(echo), fe(u)
        eo = (E > B*100**2) & (U < 0.01*E); ud = (U > E) & (E > B*100**2) & (U > B*100**2)
        cg = corr_gate(m)
        for tau in (200, 500):
            for K in (2, 4, 8):
                lg = level_gate(m, K, tau)
                for name, g in (("level", lg), ("level_or_corr", lg | cg[:len(lg)])):
                    f = lambda k: round(float(g[k[:len(g)]].mean()), 3) if k[:len(g)].any() else None
                    row = {"rt60_ms": int(rt*1000), "mix": mode, "gate": name, "tau_ms": tau, "K": K, "echo_only_n": int(eo.sum()), "echo_only_gated": f(eo), "user_dom_n": int(ud.sum()), "user_dom_gated": f(ud)}
                    out["rows"].append(row); print(row, flush=True)
json.dump(out, open('probe-results/echo_level_gate_probe.json', 'w'), indent=1)
