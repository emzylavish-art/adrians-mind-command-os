p='/workspace/voice-stream/server/whisper_loop/whisper_stt.py'
s=open(p).read()
old='''            "py_threads": _nthreads,
        }'''
assert s.count(old)==1
s=s.replace(old,'''            "py_threads": _nthreads,
            # cycle 868: decoder confidence, to test whether post-turn-3 echo turns decode with low confidence
            "min_logprob": round(min((float(getattr(x, "avg_logprob", 0.0)) for x in seg_list), default=0.0), 3),
            "max_nospeech": round(max((float(getattr(x, "no_speech_prob", 0.0)) for x in seg_list), default=0.0), 3),
            "max_cratio": round(max((float(getattr(x, "compression_ratio", 0.0)) for x in seg_list), default=0.0), 2),
        }''')
open(p,'w').write(s); print('ok')
