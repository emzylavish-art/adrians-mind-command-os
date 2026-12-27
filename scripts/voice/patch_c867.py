p='/workspace/voice-stream/server/whisper_loop/piper_tts.py'
s=open(p).read()
old='''        stage_mark("tts_start", src_id)
        it = None'''
assert s.count(old)==1
s=s.replace(old,'''        stage_mark("tts_start", src_id)
        if os.environ.get("VS_TTS_TEXT_TRACE") == "1":  # cycle 867: bot text per clause, for echo-vs-real content analysis
            from loguru import logger as _lg
            _lg.debug(f"VS-TTS text src={src_id} t={t0:.3f} text={text!r}")
        it = None''')
open(p,'w').write(s); print('ok')
