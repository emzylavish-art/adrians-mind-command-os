# Offline sweep of the correlation echo gate over a live-dumped run_file capture (/tmp/ecdbg.pkl; dump is temporary local instrumentation).
import pickle,numpy as np
D=pickle.load(open('/tmp/ecdbg.pkl','rb'))
N=len(D); mic=np.concatenate([d[0] for d in D]).astype(float); ref=np.concatenate([d[1] for d in D])
def run(th, maxlag_ms=200, hist_ms=400):
  L=int(16*maxlag_ms); H=int(16*hist_ms); ex=[];ud=[]; dly=None
  for n in range(N):
    a,b=n*320,(n+1)*320; mf=mic[a:b]; out=mf
    if (ref[max(0,b-L-320):b]**2).sum()>1e6 and mf@mf>320*100**2:
      # delay: best lag of mic history vs ref history (only past samples: causal)
      mh=mic[max(0,b-H):b]; best=(0,0)
      for lag in range(0,L+1,16):
        rr=ref[max(0,b-H)-lag:b-lag] if b-H-lag>=0 else None
        if rr is None or len(rr)!=len(mh): continue
        den=np.sqrt((mh@mh)*(rr@rr))+1e-9; c=abs(mh@rr)/den
        if c>best[0]: best=(c,lag)
      lag=best[1]; rc=ref[a-lag:b-lag] if a-lag>=0 else np.zeros(320)
      rho=abs(mf@rc)/(np.sqrt((mf@mf)*(rc@rc))+1e-9)
      if rho>th: out=mf*0.1
    if n>=3 and (D[n-3][1]**2).sum()>1e6:
      st=((mf-0.2512*D[n-3][1])**2).sum()/max((mf**2).sum(),1); red=10*np.log10((mf@mf+1)/(out@out+1))
      (ex if st<0.01 else ud if st>0.5 else []).append(red)
  ex=np.array(ex);ud=np.array(ud)
  return f"echo-only n={len(ex)} suppressed {(ex>6).mean():.2f} | user-dom n={len(ud)} suppressed {(ud>6).mean():.2f}"
import time
for th in (0.5,0.7,0.85):
  t=time.time(); print(th,run(th), f"{(time.time()-t)/N*1000:.2f} ms/frame")
