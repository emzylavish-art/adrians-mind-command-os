from pipecat.frames.frames import (
    InterimTranscriptionFrame, InterruptionFrame, TranscriptionFrame,
    TTSAudioRawFrame, TTSStartedFrame, TTSStoppedFrame,
)
from speak_state_bridge import BridgeState, INBOUND_TYPES, PIPELINE_MODES, mode_event


def test_modes_match_contract():
    assert PIPELINE_MODES == ("pipecat", "whisper_loop", "xai_realtime")
    for m in PIPELINE_MODES:
        assert mode_event(m) == {"type": "pipeline.mode", "mode": m}
    try:
        mode_event("bogus"); assert False
    except ValueError:
        pass


def test_tts_lifecycle_and_no_stamp_fields():
    s = BridgeState()
    evs = [s.frame_to_inbound(f) for f in (
        TTSStartedFrame(), TTSAudioRawFrame(audio=b"\0\0", sample_rate=16000, num_channels=1), TTSStoppedFrame())]
    assert [e["type"] for e in evs] == ["tts.start", "tts.chunk_played", "tts.end"]
    assert len({e["utterance_id"] for e in evs}) == 1
    for e in evs:
        assert e["type"] in INBOUND_TYPES and "session_id" not in e and "ts_ms" not in e
    assert s.frame_to_inbound(TTSAudioRawFrame(audio=b"", sample_rate=16000, num_channels=1)) is None


def test_stt_latency_from_speech_end():
    t = [100.0]
    s = BridgeState(clock=lambda: t[0])
    s.on_speak_event({"type": "vad.speech_end", "vad_prob": 0.1, "duration_ms": 800})
    t[0] = 100.25
    p = s.frame_to_inbound(InterimTranscriptionFrame(text="hel", user_id="u", timestamp="0"))
    t[0] = 100.4
    f = s.frame_to_inbound(TranscriptionFrame(text="hello", user_id="u", timestamp="0"))
    assert p == {"type": "stt.partial", "text": "hel", "latency_ms": 250}
    assert f == {"type": "stt.final", "text": "hello", "latency_ms": 400}


def test_bargein_yields_interruption_and_clears_utterance():
    s = BridgeState()
    s.frame_to_inbound(TTSStartedFrame(context_id="u1"))
    out = s.on_speak_event({"type": "bargein", "source": "vad", "tts_utterance_id": "u1"})
    assert isinstance(out, InterruptionFrame)
    assert s.utterance_id is None
    assert s.frame_to_inbound(TTSStoppedFrame()) is None


def test_stale_bargein_is_ignored():
    s = BridgeState()
    s.frame_to_inbound(TTSStartedFrame(context_id="u1"))
    s.frame_to_inbound(TTSStoppedFrame())
    s.frame_to_inbound(TTSStartedFrame(context_id="u2"))
    assert s.on_speak_event({"type": "bargein", "source": "vad", "tts_utterance_id": "u1"}) is None
    assert s.utterance_id == "u2" and s.stale_bargeins == 1
    assert isinstance(s.on_speak_event({"type": "bargein", "tts_utterance_id": "u2"}), InterruptionFrame)


if __name__ == "__main__":
    import sys
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for t in tests:
        t()
        print("PASS", t.__name__)
    print(f"{len(tests)} passed")
    sys.exit(0)
