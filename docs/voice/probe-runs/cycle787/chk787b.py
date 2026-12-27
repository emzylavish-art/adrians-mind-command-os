
import numpy as np, soxr
x24 = np.frombuffer(open('/workspace/voice-stream/fixtures/audio/probe_clip_24k.pcm','rb').read(), np.int16)
x8 = soxr.resample(x24, 24000, 8000, quality="HQ").astype(np.int16)[:int(2.15*8000)]
ref = soxr.resample(x8.astype(np.float32), 8000, 16000, quality="VHQ")
chunks = [x8[i:i+160] for i in range(0, len(x8), 160)]
def hf(x,a=1.6,b=2.0):
    y=x[int(a*16000):int(b*16000)]; sp=np.abs(np.fft.rfft(y*np.hanning(len(y))))**2; f=np.fft.rfftfreq(len(y),1/16000)
    return round(10*np.log10(sp[f>=4000].sum()+1e-12),1)
def snr(x):
    n=min(len(x),len(ref)); e=x[:n]-ref[:n]; return round(10*np.log10((ref[:n]**2).sum()/((e**2).sum()+1e-9)),1)
pc = np.concatenate([soxr.resample(c, 8000, 16000, quality="HQ") for c in chunks]).astype(np.float32)
print("per-chunk HQ: >4k", hf(pc), "snr", snr(pc), "held 0")
for q in ("QQ","LQ","MQ","HQ"):
    st = soxr.ResampleStream(8000, 16000, 1, dtype="int16", quality=q)
    sc = np.concatenate([st.resample_chunk(c) for c in chunks]).astype(np.float32)
    held = len(pc)-len(sc)
    print(q, ">4k", hf(sc), "snr", snr(sc), "held samples", held, "=", held/16, "ms")
print("ref >4k", hf(ref))
