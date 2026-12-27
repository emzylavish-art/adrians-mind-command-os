
import numpy as np, soxr, time
x24 = np.frombuffer(open('/workspace/voice-stream/fixtures/audio/probe_clip_24k.pcm','rb').read(), np.int16)
x8 = soxr.resample(x24, 24000, 8000, quality="HQ").astype(np.int16)[:int(2.15*8000)]
ref = soxr.resample(x8.astype(np.float32), 8000, 16000, quality="VHQ")
chunks = [x8[i:i+160] for i in range(0, len(x8), 160)]
pc = np.concatenate([soxr.resample(c, 8000, 16000, quality="HQ") for c in chunks]).astype(np.float32)
st = soxr.ResampleStream(8000, 16000, 1, dtype="int16", quality="HQ")
outs=[]; lens=[]; t0=time.perf_counter()
for c in chunks:
    o = st.resample_chunk(c); outs.append(o); lens.append(len(o))
dt=(time.perf_counter()-t0)/len(chunks)*1000
sc = np.concatenate(outs).astype(np.float32)
def hf(x,a=1.6,b=2.1):
    y=x[int(a*16000):int(b*16000)]; sp=np.abs(np.fft.rfft(y*np.hanning(len(y))))**2; f=np.fft.rfftfreq(len(y),1/16000)
    return round(10*np.log10(sp[f>=4000].sum()+1e-12),1)
# stream delay: cross-corr against ref
n=min(len(sc),len(ref)); c=np.correlate(sc[8000:20000], ref[8000:20000], 'full'); lag=int(np.argmax(c))-11999
print("per-chunk >4k dB", hf(pc), "| stream >4k dB", hf(np.roll(sc,-lag) if lag>0 else sc), "| ref >4k dB", hf(ref))
print("stream lag samples", lag, "first-chunk out len", lens[:3], "total out", len(sc), "vs", len(pc), "per-chunk ms", round(dt,4))
