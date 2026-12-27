
import numpy as np, soxr, math
class SR:
    def __init__(s, src, dst, taps_per_phase=24):
        g=math.gcd(src,dst); s.L=dst//g; s.M=src//g
        n=taps_per_phase*max(s.L,s.M)|1
        fc=0.9/max(s.L,s.M); k=np.arange(n)-(n-1)/2
        h=fc*np.sinc(fc*k)*np.kaiser(n,8.0); s.h=h/h.sum()*s.L
        s.hist=np.zeros(len(s.h)-1); s.phase=0
    def __call__(s, x):
        x=np.asarray(x,np.float64)
        up=np.zeros(len(x)*s.L); up[::s.L]=x
        buf=np.concatenate([s.hist,up]); y=np.convolve(buf,s.h,mode="valid"); s.hist=buf[len(buf)-(len(s.h)-1):]
        out=y[s.phase::s.M]; s.phase=(s.phase - len(up)) % s.M
        return out
x24 = np.frombuffer(open('/workspace/voice-stream/fixtures/audio/probe_clip_24k.pcm','rb').read(), np.int16)
x8 = soxr.resample(x24, 24000, 8000, quality="HQ").astype(np.int16)[:int(2.15*8000)]
ref = soxr.resample(x8.astype(np.float32), 8000, 16000, quality="VHQ")
chunks=[x8[i:i+160] for i in range(0,len(x8),160)]
def hf(x,a=1.6,b=2.0):
    y=x[int(a*16000):int(b*16000)]; sp=np.abs(np.fft.rfft(y*np.hanning(len(y))))**2; f=np.fft.rfftfreq(len(y),1/16000)
    return round(10*np.log10(sp[f>=4000].sum()+1e-12),1)
for tpp in (8,16,24):
    r=SR(8000,16000,tpp); d=(len(r.h)-1)//2  # group delay in 16k samples
    y=np.concatenate([r(c) for c in chunks])
    ya=y[d:]; n=min(len(ya),len(ref)); e=ya[:n]-ref[:n]
    print("taps",len(r.h),"delay ms",round(d/16,2),">4k",hf(ya),"snr",round(10*np.log10((ref[:n]**2).sum()/(e**2).sum()),1), "out/in", len(y)/len(x8))
r=SR(16000,8000,16); y=np.concatenate([r(c) for c in [ref[i:i+320] for i in range(0,len(ref),320)]]); print("down 16k->8k out/in", len(y)/len(ref))
