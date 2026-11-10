# Offline ERLE sweep over a live-dumped run_file echo capture (pickle of (mic, ref, t_cap, t) per 20 ms frame).
# Run from server/whisper_loop with PYTHONPATH=. ; the dump itself is a temporary local instrumentation, not committed.
import pickle,numpy as np, echo_guard as eg
D=pickle.load(open('/tmp/ecdbg.pkl','rb'))
def run(g):
  ex=[];dt=[]
  for n,(m,r,tc,t) in enumerate(D):
    e=g.process(m,r); mf=m.astype(float)
    if n>=3 and (D[n-3][1]**2).sum()>1e6:
      st=((mf-0.2512*D[n-3][1])**2).sum()/max((mf**2).sum(),1)
      if st<0.01: ex.append(10*np.log10((mf@mf+1)/(e@e+1)))
      elif st>0.5: dt.append(10*np.log10((mf@mf+1)/(e@e+1)))  # double-talk / user-dominated: want ~0 dB, never negative
  ex=np.array(ex); return f"echo median {np.median(ex):.1f} p10 {np.percentile(ex,10):.1f} frac<6dB {(ex<6).mean():.2f} | user-dominated min {min(dt) if dt else 'n/a'}"
for taps in (120,400):
  print(taps,'single',run(eg.NlmsEchoGuard(taps_ms=taps)))
  print(taps,'dual-old',run(eg.NlmsEchoGuard(taps_ms=taps,dual=True)))
  print(taps,'dual-new',run(eg.NlmsEchoGuard(taps_ms=taps,dual=True,copy_ratio=1.0,copy_erle=0.5)) if 'copy_erle' in eg.NlmsEchoGuard.__init__.__code__.co_varnames else 'n/a')
