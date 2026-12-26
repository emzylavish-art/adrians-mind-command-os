"""Unit tests for whisper_loop skeleton (no live audio, no network, no secrets)."""

from __future__ import annotations

import sys
from pathlib import Path

_HERE = Path(__file__).resolve().parent
_SPEAK_STATE = _HERE.parent / "speak_state"
for p in (_HERE, _SPEAK_STATE):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from pipecat.frames.frames import InterruptionFrame, TTSStartedFrame  # noqa: E402

from loop import MODE, build_processors, dry_construct  # noqa: E402
from speak_state_bridge import SpeakStateBridge, mode_event  # noqa: E402


def test_mode_announce_emits_whisper_loop():
    events: list[dict] = []
    processors = build_processors(emit=events.append)
    bridge = next(p for p in processors if isinstance(p, SpeakStateBridge))
    assert bridge.mode == "whisper_loop"
    bridge.announce_mode()
    assert events == [{"type": "pipeline.mode", "mode": "whisper_loop"}]
    assert mode_event(MODE) == {"type": "pipeline.mode", "mode": "whisper_loop"}


def test_bargein_via_shared_bridge_yields_interruption():
    events: list[dict] = []
    processors = build_processors(emit=events.append)
    bridge = next(p for p in processors if isinstance(p, SpeakStateBridge))
    bridge.state.frame_to_inbound(TTSStartedFrame(context_id="utt-wl-1"))
    out = bridge.state.on_speak_event(
        {"type": "bargein", "source": "vad", "tts_utterance_id": "utt-wl-1"}
    )
    assert isinstance(out, InterruptionFrame)
    assert bridge.state.utterance_id is None


def test_dry_construct_ok():
    result = dry_construct()
    assert result["ok"] is True
    assert result["mode"] == "whisper_loop"
    assert result["speak_state_bridge"] is True
    assert result["bridge_mode_announce"] == {"type": "pipeline.mode", "mode": "whisper_loop"}
    assert "SpeakStateBridge" in result["processor_types"]
    assert "StubWhisperSTT" in result["processor_types"]
    assert result["no_disk_speak_step"] is True



def test_parse_finite_float_and_make_vad_env_bounds(monkeypatch):
    import loop as wl

    assert wl._parse_finite_float("nan", 0.2, min_val=0.0, strict_min=True) == 0.2
    assert wl._parse_finite_float("inf", 0.2, min_val=0.0, strict_min=True) == 0.2
    assert wl._parse_finite_float("0", 0.2, min_val=0.0, strict_min=True) == 0.2
    assert wl._parse_finite_float("-0.5", None, min_val=0.0) is None
    assert wl._parse_finite_float("1.5", None, min_val=0.0, max_val=1.0) is None
    assert wl._parse_finite_float("0.65", None, min_val=0.0, max_val=1.0) == 0.65

    # Invalid VS_TURN_GRACE_MS must not crash build_processors
    monkeypatch.setenv("VS_TURN_GRACE_MS", "not-a-number")
    procs = build_processors()
    assert len(procs) >= 5


def test_stub_reset_and_metadata_guards():
    import asyncio
    from pipecat.frames.frames import TextFrame
    from pipecat.processors.frame_processor import FrameDirection
    import loop as wl

    llm = wl.StubLLM()
    tts = wl.StubTTS()
    llm.reset(True)  # type: ignore[arg-type]
    llm.reset(float("nan"))  # type: ignore[arg-type]
    tts.reset(float("inf"))  # type: ignore[arg-type]
    assert llm.cut_below_id == 0 and tts.cut_below_id == 0

    llm.reset(50)
    tts.reset(50)
    assert llm.cut_below_id == 50 and tts.cut_below_id == 50

    async def run():
        out = []
        async def _push(frame, direction=FrameDirection.DOWNSTREAM):
            out.append(frame)
        tts.push_frame = _push
        f1 = TextFrame(text="hello")
        f1.metadata[wl.TURN_SRC_KEY] = True
        await tts.process_frame(f1, FrameDirection.DOWNSTREAM)
        assert tts.dropped_replies == 0 and len(out) == 1

    asyncio.run(run())


def test_burst_play_tracker_ignores_nonfinite_and_nonpositive_inputs():
    import loop as wl

    tr = wl._BurstPlayTracker(idle_reset_s=float("nan"))
    assert tr.idle_reset_s == 0.1
    tr.start()
    tr.add(1.0, 0.25)
    tr.add(float("nan"), 0.5)
    tr.add(1.2, float("inf"))
    tr.add(1.2, -0.3)
    tr.add(1.2, 0.0)
    assert tr.burst_audio_s == 0.25
    assert tr.play_clock == 1.25
    assert tr.interrupt(float("nan")) == (None, None)
    tr.start()
    tr.add(2.0, 0.4)
    heard, queued = tr.interrupt(2.1)
    assert heard is not None and queued is not None
    assert abs(heard - 0.1) < 1e-6 and abs(queued - 0.3) < 1e-6


def test_stub_llm_tts_non_dict_metadata_invalid_frame_id_and_callable_guards():
    import asyncio
    import pytest
    from pipecat.frames.frames import (
        InterimTranscriptionFrame,
        InterruptionFrame,
        TextFrame,
        TranscriptionFrame,
        VADUserStartedSpeakingFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection
    import loop as wl

    with pytest.raises(TypeError, match="emit must be callable"):
        wl.build_processors(emit=123)  # type: ignore[arg-type]
    with pytest.raises(TypeError, match="on_frame must be callable"):
        wl.AudioFrameOut(on_frame="not-callable")  # type: ignore[arg-type]

    llm = wl.StubLLM()
    tts = wl.StubTTS()
    llm.reset(50)
    tts.reset(50)

    async def run():
        llm_out = []
        tts_out = []

        async def _push_llm(frame, direction=FrameDirection.DOWNSTREAM):
            llm_out.append(frame)

        async def _push_tts(frame, direction=FrameDirection.DOWNSTREAM):
            tts_out.append(frame)

        llm.push_frame = _push_llm
        tts.push_frame = _push_tts

        # Invalid/bool/None frame.id must not crash or corrupt cut_below_id
        bad_int = InterruptionFrame()
        bad_int.id = None  # type: ignore[assignment]
        await llm.process_frame(bad_int, FrameDirection.UPSTREAM)
        await tts.process_frame(bad_int, FrameDirection.UPSTREAM)
        assert llm.cut_below_id == 50 and tts.cut_below_id == 50

        bad_vad = VADUserStartedSpeakingFrame()
        bad_vad.id = True  # type: ignore[assignment]
        await llm.process_frame(bad_vad, FrameDirection.DOWNSTREAM)
        await tts.process_frame(bad_vad, FrameDirection.DOWNSTREAM)
        assert llm.cut_below_id == 50 and tts.cut_below_id == 50

        # Interim/Transcription with id=None must not crash and must not tag None metadata
        itf = InterimTranscriptionFrame(text="one two three four", user_id="u", timestamp="0")
        itf.id = None  # type: ignore[assignment]
        await llm.process_frame(itf, FrameDirection.DOWNSTREAM)
        tf = TranscriptionFrame(text="hello world", user_id="u", timestamp="0")
        tf.id = None  # type: ignore[assignment]
        await llm.process_frame(tf, FrameDirection.DOWNSTREAM)
        replies = [f for f in llm_out if type(f) is TextFrame]
        assert len(replies) == 2
        assert all(wl.TURN_SRC_KEY not in r.metadata for r in replies)

        # Non-dict truthy metadata on TextFrame must not raise AttributeError in StubTTS
        f_bad_meta = TextFrame(text="still speaks")
        f_bad_meta.metadata = ["not", "a", "dict"]  # type: ignore[assignment]
        await tts.process_frame(f_bad_meta, FrameDirection.DOWNSTREAM)
        assert tts.dropped_replies == 0
        assert any(type(f) is TextFrame and f.text == "still speaks" for f in tts_out)

    asyncio.run(run())


def test_cycle557_loop_overflow_unicode_and_non_str_text_guards():
    import asyncio
    from pipecat.frames.frames import InterimTranscriptionFrame, InterruptionFrame, TextFrame
    from pipecat.processors.frame_processor import FrameDirection
    import loop as wl

    # _valid_cut_id rejects oversized ints (> sys.maxsize) without OverflowError
    huge = 10**400
    assert wl._valid_cut_id(huge) is None
    assert wl._valid_cut_id(True) is None
    assert wl._valid_cut_id(float("nan")) is None

    # _parse_finite_float / _parse_finite_int reject bool and non-ASCII Unicode digits
    assert wl._parse_finite_float(True, 0.2) == 0.2  # type: ignore[arg-type]
    assert wl._parse_finite_float("٣.5", 0.2) == 0.2
    assert wl._parse_finite_int(True, 5) == 5  # type: ignore[arg-type]
    assert wl._parse_finite_int("٣", 5) == 5

    # _BurstPlayTracker handles huge ints without OverflowError
    b = wl._BurstPlayTracker(idle_reset_s=huge)  # type: ignore[arg-type]
    assert b.idle_reset_s == 0.1
    b.add(huge, 0.02)  # type: ignore[arg-type]
    b.add(0.0, huge)  # type: ignore[arg-type]
    assert b.burst_audio_s == 0.0
    b.add(0.0, 0.05)
    assert b.interrupt(huge) == (None, None)  # type: ignore[arg-type]

    # StubLLM ignores oversized frame.id (> sys.maxsize) and non-str text without crashing
    llm = wl.StubLLM()
    llm.reset(huge)
    assert llm.cut_below_id == 0

    async def run():
        out = []
        async def _push(frame, direction=FrameDirection.DOWNSTREAM):
            out.append(frame)
        llm.push_frame = _push
        itf = InterimTranscriptionFrame(text="ok", user_id="u", timestamp="0")
        itf.text = None  # type: ignore[assignment]
        itf.id = huge + 1
        await llm.process_frame(itf, FrameDirection.DOWNSTREAM)
        intr = InterruptionFrame()
        intr.id = huge + 2
        await llm.process_frame(intr, FrameDirection.UPSTREAM)
        assert llm.cut_below_id == 0
        assert any(isinstance(f, InterimTranscriptionFrame) for f in out)

    asyncio.run(run())


def test_cycle585_stub_cancel_cleanup_and_fallbacks_clear(monkeypatch):
    import asyncio
    from pipecat.frames.frames import CancelFrame, InterimTranscriptionFrame, TextFrame
    from pipecat.processors.frame_processor import FrameDirection
    import loop as wl

    llm = wl.StubLLM()
    tts = wl.StubTTS()

    async def run():
        llm_out = []
        tts_out = []

        async def _push_llm(frame, direction=FrameDirection.DOWNSTREAM):
            llm_out.append(frame)

        async def _push_tts(frame, direction=FrameDirection.DOWNSTREAM):
            tts_out.append(frame)

        llm.push_frame = _push_llm
        tts.push_frame = _push_tts

        itf = InterimTranscriptionFrame(text="one two three", user_id="u", timestamp="0")
        itf.id = 10
        await llm.process_frame(itf, FrameDirection.DOWNSTREAM)
        assert llm.early_src_id == 10

        cf = CancelFrame()
        cf.id = 20
        await llm.process_frame(cf, FrameDirection.DOWNSTREAM)
        assert llm.early_src_id is None
        assert llm.cut_below_id == 20
        assert any(isinstance(f, CancelFrame) for f in llm_out)

        t = TextFrame(text="hi")
        await tts.process_frame(t, FrameDirection.DOWNSTREAM)
        assert tts.speaking is True
        await tts.process_frame(cf, FrameDirection.DOWNSTREAM)
        assert tts.speaking is False
        assert tts.cut_below_id == 20
        assert any(isinstance(f, CancelFrame) for f in tts_out)

        # reset() clears state and advances watermark monotonically
        llm.early_src_id = 30
        tts.speaking = True
        llm.reset(25)
        tts.reset(25)
        assert llm.early_src_id is None and llm.cut_below_id == 25
        assert tts.speaking is False and tts.cut_below_id == 25

    asyncio.run(run())

    # preload_models clears stale FALLBACKS entry on success
    wl.FALLBACKS["stt"] = "stale preload error"
    monkeypatch.setenv("VS_WHISPER_STT", "faster")
    monkeypatch.delenv("VS_WHISPER_TTS", raising=False)
    monkeypatch.delenv("VS_WHISPER_LLM", raising=False)
    import whisper_stt
    monkeypatch.setattr(whisper_stt, "load_model", lambda *a, **k: object())
    res = wl.preload_models(parallel=False, warmup=False)
    assert res["errors"] == {}
    assert "stt" not in wl.FALLBACKS



def test_cycle611_stub_llm_and_tts_drop_stale_untagged_textframes():
    import asyncio
    import loop as wl
    from pipecat.frames.frames import CancelFrame, TextFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def run():
        llm = wl.StubLLM()
        tts = wl.StubTTS()
        llm_out, tts_out = [], []

        async def push_llm(frame, direction=FrameDirection.DOWNSTREAM):
            llm_out.append(frame)

        async def push_tts(frame, direction=FrameDirection.DOWNSTREAM):
            tts_out.append(frame)

        llm.push_frame = push_llm
        tts.push_frame = push_tts

        cf = CancelFrame()
        cf.id = 50
        await llm.process_frame(cf, FrameDirection.DOWNSTREAM)
        await tts.process_frame(cf, FrameDirection.DOWNSTREAM)
        assert llm.cut_below_id == 50
        assert tts.cut_below_id == 50

        # Untagged stale TextFrame (id < cut_below_id) must be dropped by both StubLLM and StubTTS
        stale = TextFrame(text="stale pre-cancel")
        stale.id = 40
        await llm.process_frame(stale, FrameDirection.DOWNSTREAM)
        await tts.process_frame(stale, FrameDirection.DOWNSTREAM)
        assert llm.dropped_turns == 1
        assert tts.dropped_replies == 1
        assert tts.speaking is False
        assert not any(isinstance(f, TextFrame) for f in llm_out)
        assert not any(isinstance(f, TextFrame) for f in tts_out)

        # Fresh untagged TextFrame (id >= cut_below_id) passes and is tagged with TURN_SRC_KEY
        fresh = TextFrame(text="fresh post-cancel")
        fresh.id = 60
        await llm.process_frame(fresh, FrameDirection.DOWNSTREAM)
        replies = [f for f in llm_out if isinstance(f, TextFrame)]
        assert len(replies) == 1
        assert replies[0].metadata.get(wl.TURN_SRC_KEY) == 60
        await tts.process_frame(replies[0], FrameDirection.DOWNSTREAM)
        assert tts.speaking is True

    asyncio.run(run())


def test_cycle615_stub_llm_and_tts_end_frame_reset_and_untagged_id_none_drop():
    import asyncio
    import loop as wl
    from pipecat.frames.frames import EndFrame, InterimTranscriptionFrame, TextFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def run():
        llm = wl.StubLLM()
        tts = wl.StubTTS()
        llm_out, tts_out = [], []

        async def push_llm(frame, direction=FrameDirection.DOWNSTREAM):
            llm_out.append(frame)

        async def push_tts(frame, direction=FrameDirection.DOWNSTREAM):
            tts_out.append(frame)

        llm.push_frame = push_llm
        tts.push_frame = push_tts

        itf = InterimTranscriptionFrame(text="one two three", user_id="u", timestamp="0")
        itf.id = 10
        await llm.process_frame(itf, FrameDirection.DOWNSTREAM)
        assert llm.early_src_id == 10

        t0 = TextFrame(text="speaking before end")
        t0.id = 11
        await tts.process_frame(t0, FrameDirection.DOWNSTREAM)
        assert tts.speaking is True

        ef = EndFrame()
        ef.id = 50
        await llm.process_frame(ef, FrameDirection.DOWNSTREAM)
        await tts.process_frame(ef, FrameDirection.DOWNSTREAM)
        assert llm.early_src_id is None
        assert llm.cut_below_id == 50
        assert tts.speaking is True  # graceful EndFrame preserves completed turn status
        assert tts.cut_below_id == 50
        assert any(isinstance(f, EndFrame) for f in llm_out)
        assert any(isinstance(f, EndFrame) for f in tts_out)

        # Untagged id=None TextFrame must be dropped once cut_below_id > 0
        tts.speaking = False
        untagged = TextFrame(text="untagged after end")
        untagged.id = None
        await llm.process_frame(untagged, FrameDirection.DOWNSTREAM)
        await tts.process_frame(untagged, FrameDirection.DOWNSTREAM)
        assert llm.dropped_turns == 1
        assert tts.dropped_replies == 1
        assert tts.speaking is False

        # Stale TURN_SRC_KEY overrides newer frame.id on StubLLM
        stale_src = TextFrame(text="stale src newer fid")
        stale_src.id = 80
        stale_src.metadata[wl.TURN_SRC_KEY] = 40
        await llm.process_frame(stale_src, FrameDirection.DOWNSTREAM)
        assert llm.dropped_turns == 2

        # Fresh TURN_SRC_KEY overrides older frame.id on StubLLM and propagates TURN_SRC_KEY
        fresh_src = TextFrame(text="fresh src older fid")
        fresh_src.id = 30
        fresh_src.metadata[wl.TURN_SRC_KEY] = 60
        llm_out.clear()
        await llm.process_frame(fresh_src, FrameDirection.DOWNSTREAM)
        replies = [f for f in llm_out if isinstance(f, TextFrame)]
        assert len(replies) == 1
        assert replies[0].metadata.get(wl.TURN_SRC_KEY) == 60

    asyncio.run(run())

if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for t in tests:
        t()
        print("PASS", t.__name__)
    print(f"{len(tests)} passed")
    sys.exit(0)


def test_cycle639_valid_cut_id_negative_audio_byte_len_and_strict_json(capsys):
    """Cycle 639: _valid_cut_id rejects negative values, _audio_byte_len handles empty/released buffers, and main uses strict JSON."""
    import json
    import loop as wl

    assert wl._valid_cut_id(-1) is None
    assert wl._valid_cut_id(-3.5) is None
    assert wl._valid_cut_id(0) == 0
    assert wl._valid_cut_id(42) == 42

    assert wl._audio_byte_len(b"") == 0
    assert wl._audio_byte_len(b"1234") == 4
    assert wl._audio_byte_len(bytearray(6)) == 6
    mv = memoryview(bytearray(8))
    assert wl._audio_byte_len(mv) == 8
    mv.release()
    assert wl._audio_byte_len(mv) == 0
    assert wl._audio_byte_len(None) == 0

    rc = wl.main(["--dry-construct"])
    assert rc == 0
    parsed = json.loads(capsys.readouterr().out)
    assert parsed["ok"] is True
    assert parsed["mode"] == "whisper_loop"


def test_cycle677_whisper_loop_guards_validation_and_pcm_alignment(monkeypatch, tmp_path):
    """Cycle 677: AudioFrameOut callable guard, fail-fast build/run_file validation, env normalization, empty-IR FFT guard, and even 16-bit PCM chunk alignment."""
    import asyncio
    import builtins
    import numpy as np
    import pytest
    import loop as wl
    from pipecat.frames.frames import TextFrame
    from pipecat.processors.frame_processor import FrameDirection

    # 1. AudioFrameOut tolerates mutated non-callable _on_frame
    async def check_audio_out():
        ao = wl.AudioFrameOut(on_frame=lambda f: None)
        ao._on_frame = "not-callable"  # type: ignore[assignment]
        ao_out = []
        async def _push(f, d=FrameDirection.DOWNSTREAM):
            ao_out.append(f)
        ao.push_frame = _push
        t1 = TextFrame(text="hello")
        await ao.process_frame(t1, FrameDirection.DOWNSTREAM)
        assert ao_out == [t1]

    asyncio.run(check_audio_out())

    # 2. build_processors fails fast on invalid on_out before make_vad/make_stt/make_llm/make_tts
    called = []
    monkeypatch.setattr(wl, "make_vad", lambda: called.append("vad") or None)
    monkeypatch.setattr(wl, "make_stt", lambda: called.append("stt") or wl.StubWhisperSTT())
    with pytest.raises(TypeError, match="on_out"):
        wl.build_processors(on_out="not-callable")  # type: ignore[arg-type]
    assert called == []

    # 3. build_worker rejects non-Pipeline objects
    with pytest.raises(TypeError, match="Pipeline"):
        wl.build_worker("not-a-pipeline")  # type: ignore[arg-type]

    # 4. _convolve_valid_fft handles empty impulse response safely
    empty_res = wl._convolve_valid_fft(np.ones(16, dtype=np.float64), np.zeros(0, dtype=np.float64))
    assert empty_res.shape == (0,) and empty_res.dtype == np.float64

    # 5. run_file fails fast on missing path or directory before preload_models()
    preload_calls = []
    monkeypatch.setattr(wl, "preload_models", lambda *a, **k: preload_calls.append(1) or {})
    with pytest.raises(FileNotFoundError):
        asyncio.run(wl.run_file(str(tmp_path / "missing.pcm"), paced=False, tail_s=0.0))
    with pytest.raises(IsADirectoryError):
        asyncio.run(wl.run_file(str(tmp_path), paced=False, tail_s=0.0))
    assert preload_calls == []

    # 6. run_file handles odd-step sample_rate (125 Hz -> 125*2*20//1000 == 5) without crashing int16 framing
    monkeypatch.undo()
    for k in ("VS_WHISPER_STT", "VS_WHISPER_TTS", "VS_WHISPER_LLM", "VS_VAD", "VS_ECHO_GUARD"):
        monkeypatch.delenv(k, raising=False)
    pcm = tmp_path / "lowrate.pcm"
    pcm.write_bytes(b"\x00\x00" * 50)
    out = asyncio.run(asyncio.wait_for(wl.run_file(str(pcm), sample_rate=125, paced=False, tail_s=0.05), timeout=20))
    assert out["mode"] == "whisper_loop"
    assert out["no_disk_speak_step"] is True

    # 7. Env whitespace/case normalization in make_stt / make_tts / make_llm / make_vad
    wl.FALLBACKS.clear()
    monkeypatch.setenv("VS_WHISPER_STT", "  FASTER  ")
    real_import = builtins.__import__
    def fake_import(mod, *a, **k):
        if mod == "whisper_stt":
            raise ImportError("blocked whisper_stt")
        return real_import(mod, *a, **k)
    monkeypatch.setattr(builtins, "__import__", fake_import)
    stt = wl.make_stt()
    assert isinstance(stt, wl.StubWhisperSTT)
    assert "stt" in wl.FALLBACKS
    wl.FALLBACKS.clear()

def test_cycle687_whisper_loop_direction_fallbacks_and_preload_guards(monkeypatch):
    """Cycle 687: StubLLM and StubTTS ignore upstream transcription/TextFrame without
    generating replies or flipping speaking, make_* clears stale FALLBACKS when switched
    back to stub/disabled, and preload_models returns finite warmup_ms cleanly from workers."""
    import asyncio
    import json
    import loop as wl
    from pipecat.frames.frames import (
        InterimTranscriptionFrame,
        TextFrame,
        TranscriptionFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection

    async def check_upstream():
        llm = wl.StubLLM()
        out = []

        async def _push(f, d=FrameDirection.DOWNSTREAM):
            out.append((f, d))

        llm.push_frame = _push

        up_it = InterimTranscriptionFrame(text="one two three four", user_id="u", timestamp="")
        up_it.id = 99
        up_tf = TranscriptionFrame(text="upstream text frame", user_id="u", timestamp="")
        up_tf.id = 100
        up_txt = TextFrame(text="upstream plain text")
        up_txt.id = 101
        await llm.process_frame(up_it, FrameDirection.UPSTREAM)
        await llm.process_frame(up_tf, FrameDirection.UPSTREAM)
        await llm.process_frame(up_txt, FrameDirection.UPSTREAM)
        assert out == [
            (up_it, FrameDirection.UPSTREAM),
            (up_tf, FrameDirection.UPSTREAM),
            (up_txt, FrameDirection.UPSTREAM),
        ]
        assert llm.early_src_id is None

        tts = wl.StubTTS()
        tts_out = []

        async def _push_tts(f, d=FrameDirection.DOWNSTREAM):
            tts_out.append((f, d))

        tts.push_frame = _push_tts
        await tts.process_frame(up_txt, FrameDirection.UPSTREAM)
        assert tts.speaking is False
        assert tts_out == [(up_txt, FrameDirection.UPSTREAM)]

    asyncio.run(check_upstream())

    # make_stt / make_tts / make_llm / make_vad clear stale FALLBACKS when switched back to stub/disabled
    wl.FALLBACKS.update({"stt": "old", "tts": "old", "llm": "old", "vad": "old"})
    for k in ("VS_WHISPER_STT", "VS_WHISPER_TTS", "VS_WHISPER_LLM", "VS_VAD"):
        monkeypatch.delenv(k, raising=False)
    assert isinstance(wl.make_stt(), wl.StubWhisperSTT)
    assert isinstance(wl.make_tts(), wl.StubTTS)
    assert isinstance(wl.make_llm(), wl.StubLLM)
    assert wl.make_vad() is None
    assert wl.FALLBACKS == {}

    # preload_models ignores non-finite warmup_model output so JSON serialization never crashes
    monkeypatch.setenv("VS_WHISPER_STT", "faster")
    import whisper_stt

    monkeypatch.setattr(whisper_stt, "load_model", lambda *a, **k: object())
    monkeypatch.setattr(whisper_stt, "warmup_model", lambda *a, **k: float("nan"))
    res = wl.preload_models(parallel=True, warmup=True)
    assert res["errors"] == {}
    assert "stt" not in res["warmup_ms"]
    json.dumps(res, allow_nan=False)

    monkeypatch.setattr(whisper_stt, "warmup_model", lambda *a, **k: 12.5)
    res2 = wl.preload_models(parallel=True, warmup=True)
    assert res2["warmup_ms"]["stt"] == 12.5
def test_cycle714_whisper_loop_text_bounds_and_audio_out_isolation():
    import asyncio
    import loop as wl
    from pipecat.frames.frames import InterimTranscriptionFrame, TextFrame, TranscriptionFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def check():
        # 1. StubLLM clamps oversized partial, final, and plain TextFrame payloads to _MAX_TEXT_CHARS
        llm = wl.StubLLM()
        out = []

        async def _push_llm(f, d=FrameDirection.DOWNSTREAM):
            out.append(f)

        llm.push_frame = _push_llm

        huge_partial = "one two three " + ("a" * (wl._MAX_TEXT_CHARS + 500))
        it = InterimTranscriptionFrame(text=huge_partial, user_id="u", timestamp="")
        it.id = 10
        await llm.process_frame(it, FrameDirection.DOWNSTREAM)
        replies = [f for f in out if type(f) is TextFrame]
        assert len(replies) == 1
        assert replies[0].text.startswith("[whisper-llm] ")
        assert len(replies[0].text) == len("[whisper-llm] ") + wl._MAX_TEXT_CHARS

        out.clear()
        huge_final = "b" * (wl._MAX_TEXT_CHARS + 500)
        tf = TranscriptionFrame(text=huge_final, user_id="u", timestamp="")
        tf.id = 11
        await llm.process_frame(tf, FrameDirection.DOWNSTREAM)
        # Early reply already fired for turn, so now test fresh turn with final only
        out.clear()
        tf2 = TranscriptionFrame(text=huge_final, user_id="u", timestamp="")
        tf2.id = 12
        await llm.process_frame(tf2, FrameDirection.DOWNSTREAM)
        replies2 = [f for f in out if type(f) is TextFrame]
        assert len(replies2) == 1
        assert len(replies2[0].text) == len("[whisper-llm] ") + wl._MAX_TEXT_CHARS

        # 2. AudioFrameOut isolates throwing on_frame callbacks and still forwards frames downstream
        def boom(_frame):
            raise RuntimeError("sink failed")

        ao = wl.AudioFrameOut(on_frame=boom)
        pushed = []

        async def _push_ao(f, d=FrameDirection.DOWNSTREAM):
            pushed.append((f, d))

        ao.push_frame = _push_ao
        f1 = TextFrame(text="hello")
        await ao.process_frame(f1, FrameDirection.DOWNSTREAM)
        assert ao.on_frame_errors == 1
        assert pushed == [(f1, FrameDirection.DOWNSTREAM)]

    asyncio.run(check())


def test_cycle726_loop_mapping_stale_turn_guards():
    """Cycle 726: StubLLM and StubTTS accept MappingProxyType TURN_SRC_KEY across
    InterimTranscriptionFrame, TranscriptionFrame, and TextFrame, preserving TURN_SRC_KEY."""
    import asyncio
    from types import MappingProxyType
    from pipecat.frames.frames import (
        InterimTranscriptionFrame,
        InterruptionFrame,
        TextFrame,
        TranscriptionFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection
    import loop as wl

    async def check():
        llm = wl.StubLLM()
        tts = wl.StubTTS()
        llm_out = []
        tts_out = []

        async def _push_llm(f, d=FrameDirection.DOWNSTREAM):
            llm_out.append(f)

        async def _push_tts(f, d=FrameDirection.DOWNSTREAM):
            tts_out.append(f)

        llm.push_frame = _push_llm
        tts.push_frame = _push_tts

        intr = InterruptionFrame()
        intr.id = 50
        await llm.process_frame(intr, FrameDirection.DOWNSTREAM)
        await tts.process_frame(intr, FrameDirection.DOWNSTREAM)
        assert llm.cut_below_id == 50
        assert tts.cut_below_id == 50
        llm_out.clear()
        tts_out.clear()

        # Stale MappingProxyType TURN_SRC_KEY on Interim, Final, TextFrame, and StubTTS
        stale_interim = InterimTranscriptionFrame(text="one two three four", user_id="u", timestamp="")
        stale_interim.id = 99
        stale_interim.metadata = MappingProxyType({wl.TURN_SRC_KEY: 40})
        await llm.process_frame(stale_interim, FrameDirection.DOWNSTREAM)
        assert [f for f in llm_out if type(f) is TextFrame] == []

        stale_final = TranscriptionFrame(text="hello there", user_id="u", timestamp="")
        stale_final.id = 99
        stale_final.metadata = MappingProxyType({wl.TURN_SRC_KEY: 40})
        await llm.process_frame(stale_final, FrameDirection.DOWNSTREAM)
        assert [f for f in llm_out if type(f) is TextFrame] == []
        assert llm.dropped_turns == 1

        # Stale TextFrame with MappingProxyType TURN_SRC_KEY dropped by both StubLLM and StubTTS
        stale_txt = TextFrame(text="old reply")
        stale_txt.id = 99
        stale_txt.metadata = MappingProxyType({wl.TURN_SRC_KEY: 49})
        await llm.process_frame(stale_txt, FrameDirection.DOWNSTREAM)
        await tts.process_frame(stale_txt, FrameDirection.DOWNSTREAM)
        assert llm.dropped_turns == 2
        assert tts.dropped_replies == 1
        assert tts_out == []

        # Untagged TextFrame with id=None after cut_below_id > 0 is dropped
        untagged_txt = TextFrame(text="ghost reply")
        untagged_txt.id = None  # type: ignore[assignment]
        await llm.process_frame(untagged_txt, FrameDirection.DOWNSTREAM)
        await tts.process_frame(untagged_txt, FrameDirection.DOWNSTREAM)
        assert llm.dropped_turns == 3
        assert tts.dropped_replies == 2

        # Fresh TranscriptionFrame & TextFrame with MappingProxyType TURN_SRC_KEY >= 50 pass through
        fresh_final = TranscriptionFrame(text="fresh turn", user_id="u", timestamp="")
        fresh_final.id = 10
        fresh_final.metadata = MappingProxyType({wl.TURN_SRC_KEY: 55})
        await llm.process_frame(fresh_final, FrameDirection.DOWNSTREAM)
        replies = [f for f in llm_out if type(f) is TextFrame]
        assert len(replies) == 1
        assert replies[0].metadata[wl.TURN_SRC_KEY] == 55

        await tts.process_frame(replies[0], FrameDirection.DOWNSTREAM)
        assert len(tts_out) == 1
        assert tts.speaking is True

    asyncio.run(check())


def test_cycle728_loop_cut_id_bounds():
    import asyncio
    import sys
    from pipecat.frames.frames import InterruptionFrame, TextFrame
    from pipecat.processors.frame_processor import FrameDirection
    import loop as wl

    assert wl._valid_cut_id(0) == 0
    assert wl._valid_cut_id(sys.maxsize) == sys.maxsize
    assert wl._valid_cut_id(sys.maxsize + 1) is None
    assert wl._valid_cut_id(-1) is None
    assert wl._valid_cut_id(1e30) is None
    assert wl._valid_cut_id(-0.5) is None
    assert wl._valid_cut_id(42.9) == 42

    llm = wl.StubLLM()
    tts = wl.StubTTS()
    llm.reset(10)
    tts.reset(10)
    llm.reset(sys.maxsize + 1)
    tts.reset(sys.maxsize + 1)
    assert llm.cut_below_id == 10 and tts.cut_below_id == 10

    async def check():
        out = []

        async def _push(f, d=FrameDirection.DOWNSTREAM):
            out.append(f)

        tts.push_frame = _push
        intr = InterruptionFrame()
        intr.id = sys.maxsize + 5
        await tts.process_frame(intr, FrameDirection.UPSTREAM)
        assert tts.cut_below_id == 10

        fresh = TextFrame(text="still valid")
        fresh.id = 11
        await tts.process_frame(fresh, FrameDirection.DOWNSTREAM)
        assert [f for f in out if isinstance(f, TextFrame)] == [fresh]

    asyncio.run(check())


def test_cycle741_loop_run_file_path_and_cli_hardening(monkeypatch):
    """Cycle 741: run_file pcm_path control-char/bytes/length guards and main(argv) strict-ok guards."""
    import asyncio
    import pytest
    import loop as wl
    for bad_path in (
        b"/tmp/audio.pcm",
        bytearray(b"/tmp/audio.pcm"),
        "",
        "   ",
        "/tmp/bad\x00.pcm",
        "/tmp/bad\n.pcm",
        "/tmp/" + "a" * 4100 + ".pcm",
    ):
        with pytest.raises(ValueError):
            asyncio.run(wl.run_file(bad_path))

    for bad_argv in ("--dry-construct", b"--dry-construct", bytearray(b"--dry-construct"), memoryview(b"--dry-construct")):
        assert wl.main(bad_argv) == 2

    monkeypatch.setattr(wl, "dry_construct", lambda: {"ok": 1})
    assert wl.main(["--dry-construct"]) == 1
    monkeypatch.setattr(wl, "dry_construct", lambda: {"ok": "true"})
    assert wl.main(["--dry-construct"]) == 1
    monkeypatch.setattr(wl, "dry_construct", lambda: {"ok": True})
    assert wl.main(["--dry-construct"]) == 0
