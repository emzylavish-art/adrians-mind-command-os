p='server/whisper_loop/loop.py'
s=open(p).read()
a='        proc = VADProcessor(vad_analyzer=SileroVADAnalyzer(params=VADParams(**kw)))'
assert s.count(a)==1
s=s.replace(a,'''        _cls = SileroVADAnalyzer
        if setting("VS_VAD_TRACE").strip() == "1":  # cycle 840: opt-in conf/vol trace on VAD stops
            from vad_trace import traced
            _cls = traced(SileroVADAnalyzer)
        proc = VADProcessor(vad_analyzer=_cls(params=VADParams(**kw)))''')
open(p,'w').write(s);print('ok')