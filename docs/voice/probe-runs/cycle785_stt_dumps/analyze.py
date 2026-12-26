
import numpy as np, soxr, sys
sys.path.insert(0,'/workspace/voice-stream/server/whisper_loop')
from faster_whisper import WhisperModel
m = WhisperModel("base.en", device="cpu", compute_type="int8", download_root="/workspace/voice-stream/.models")
def dec(x, **kw):
    s,_ = m.transcribe(x, language="en", beam_size=1, vad_filter=False, condition_on_previous_text=False, temperature=0.0, **kw)
    return " ".join(t.text.strip() for t in s)
def env(x):
    hop=320; return [round(float(np.sqrt(np.mean(x[i:i+hop]**2))),4) for i in range(0,len(x)-hop+1,hop)]
x24 = np.frombuffer(open('/workspace/voice-stream/fixtures/audio/probe_clip_24k.pcm','rb').read(), np.int16).astype(np.float32)/32768
nb = soxr.resample(soxr.resample(x24,24000,8000),8000,16000)
for f in ['clean_8k/stt_0009.npy','full_3g/stt_0001.npy']:
    d = np.load('/tmp/hf3g_ablation/'+f)
    e = env(d)
    print(f, len(d)/16000, 'peak', round(float(np.abs(d).max()),3), 'last 400ms env', e[-20:])
    print('  as-is:', dec(d))
    print('  +200ms zeros:', dec(np.concatenate([d, np.zeros(3200,np.float32)])))
    # align dump against clean nb clip to see where it ends in the source
    corr = np.correlate(nb[:int(3.2*16000)], d[:8000]/ (np.linalg.norm(d[:8000])+1e-9), 'valid')
    off = int(np.argmax(np.abs(corr)))
    print('  starts at src', round(off/16000,3),'ends at src', round((off+len(d))/16000,3))
    src_seg = nb[off:off+len(d)]
    print('  src same span:', dec(src_seg))
    print('  src span +150ms:', dec(nb[off:off+len(d)+2400]))
    print('  dump/src gain', round(float(np.std(d)/(np.std(src_seg)+1e-9)),3))
e = env(nb); print('src env 2.0-2.8s', e[100:140])
