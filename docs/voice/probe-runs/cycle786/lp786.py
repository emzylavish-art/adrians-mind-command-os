
import numpy as np, soxr
from faster_whisper import WhisperModel
m = WhisperModel("base.en", device="cpu", compute_type="int8", download_root="/workspace/voice-stream/.models")
def dec(x):
  q,_=m.transcribe(x,language="en",beam_size=1,vad_filter=False,condition_on_previous_text=False,temperature=0.0); return " ".join(t.text.strip() for t in q)
def lp(x):  # ideal band-limit to <4 kHz via soxr 16k->8k->16k
  return soxr.resample(soxr.resample(x,16000,8000,quality="VHQ"),8000,16000,quality="VHQ")[:len(x)]
for f in ("clean_8k_turn1","full_3g_turn1"):
  d=np.load(f"/workspace/voice-stream/docs/voice/probe-runs/cycle785_stt_dumps/{f}.npy")
  z=np.zeros(16000,np.float32)
  print(f, "| raw:",dec(d),"| lp4k:",dec(lp(d)),"| raw+1s:",dec(np.concatenate([d,z])),"| lp4k+1s:",dec(np.concatenate([lp(d),z])))
