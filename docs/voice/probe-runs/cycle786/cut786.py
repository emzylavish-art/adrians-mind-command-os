
import numpy as np, soxr
from faster_whisper import WhisperModel
x24 = np.frombuffer(open('/workspace/voice-stream/fixtures/audio/probe_clip_24k.pcm','rb').read(), np.int16).astype(np.float32)/32768
nb = soxr.resample(soxr.resample(x24,24000,8000),8000,16000); wb = soxr.resample(x24,24000,16000)
for mn in ("base.en","tiny.en"):
  m = WhisperModel(mn, device="cpu", compute_type="int8", download_root="/workspace/voice-stream/.models")
  for name,x in (("8k",nb),("16k",wb)):
    row=[]
    for cut in (2.10,2.15,2.20,2.25,2.30,2.35,2.40):
      y=np.concatenate([x[:int(cut*16000)], np.zeros(16000,np.float32)])
      s,_=m.transcribe(y,language="en",beam_size=1,vad_filter=False,condition_on_previous_text=False,temperature=0.0)
      t=" ".join(q.text.strip() for q in s); row.append((cut, "americans" in t.lower(), t))
    print(mn,name,[(c,ok) for c,ok,_ in row]); print("   ",[t for *_,t in row][1], "|", [t for *_,t in row][4])
