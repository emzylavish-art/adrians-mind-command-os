
import numpy as np, soxr
from faster_whisper import WhisperModel
x24 = np.frombuffer(open('/workspace/voice-stream/fixtures/audio/probe_clip_24k.pcm','rb').read(), np.int16).astype(np.float32)/32768
nb = soxr.resample(soxr.resample(x24,24000,8000),8000,16000)
d = np.load('/workspace/voice-stream/docs/voice/probe-runs/cycle785_stt_dumps/clean_8k_turn1.npy')
n=len(d); s=nb[:n].copy(); s[int(2.15*16000):]=0
def bands(x,a=1.6,b=2.15):
  y=x[int(a*16000):int(b*16000)]; sp=np.abs(np.fft.rfft(y*np.hanning(len(y))))**2; f=np.fft.rfftfreq(len(y),1/16000)
  edges=[0,500,1000,2000,3000,3400,3800,4000,8000]
  return [round(10*np.log10(sp[(f>=lo)&(f<hi)].sum()+1e-12),1) for lo,hi in zip(edges,edges[1:])]
print("bands Hz edges 0,500,1k,2k,3k,3.4k,3.8k,4k,8k")
print("dump dB", bands(d)); print("src  dB", bands(s))
lagc=np.correlate(d[8000:24000], s[8000:24000], 'full'); print("lag samples", int(np.argmax(lagc))-15999)
err=d-s; print("SNR dump vs src dB", round(10*np.log10((s**2).sum()/((err**2).sum()+1e-12)),1))
m = WhisperModel("base.en", device="cpu", compute_type="int8", download_root="/workspace/voice-stream/.models")
def dec(x):
  q,_=m.transcribe(x,language="en",beam_size=1,vad_filter=False,condition_on_previous_text=False,temperature=0.0); return " ".join(t.text.strip() for t in q)
print("dump:",dec(d)); print("src same length+fixture cut:",dec(s))
# swap halves: src speech with dump tail and vice versa
k=int(1.6*16000)
print("src[:1.6]+dump[1.6:]:",dec(np.concatenate([s[:k],d[k:]])))
print("dump[:1.6]+src[1.6:]:",dec(np.concatenate([d[:k],s[k:]])))
