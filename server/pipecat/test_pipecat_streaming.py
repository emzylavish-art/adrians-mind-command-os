"""pipecat pipeline frame-level checks via pipecat.tests.utils.run_test (no audio, no network)."""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

_HERE = Path(__file__).resolve().parent
for p in (_HERE, _HERE.parent / "speak_state"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from pipecat.frames.frames import (
    CancelFrame,  # noqa: E402
    InterimTranscriptionFrame, InterruptionFrame, TextFrame, TranscriptionFrame,
    VADUserStartedSpeakingFrame,
)
from pipecat.pipeline.pipeline import Pipeline  # noqa: E402
from pipecat.tests.utils import SleepFrame, run_test  # noqa: E402

from pipeline import TURN_SRC_KEY, StubLLM, StubTTS  # noqa: E402
from speak_state_bridge import SpeakStateBridge  # noqa: E402

TS = "2026-11-09T00:00:00Z"


def _run(frames, with_llm=False):
    events: list[dict] = []
    llm = StubLLM()
    tts = StubTTS()
    pipe = Pipeline([llm, tts, SpeakStateBridge(emit=events.append, mode="pipecat")])
    down, _ = asyncio.run(run_test(pipe, frames_to_send=frames))
    return (events, list(down), tts, llm) if with_llm else (events, list(down), tts)


def test_transcripts_reach_speak_state_and_reply_after_final():
    events, down, tts = _run([
        InterimTranscriptionFrame(text="what time", user_id="u", timestamp=TS),
        TranscriptionFrame(text="what time is it", user_id="u", timestamp=TS),
    ])
    types = [e["type"] for e in events]
    assert types[0] == "pipeline.mode"
    assert types.count("stt.partial") == 1 and types.count("stt.final") == 1
    seq = ["reply" if type(f) is TextFrame else type(f).__name__ for f in down
           if isinstance(f, TextFrame)]
    assert seq == ["InterimTranscriptionFrame", "TranscriptionFrame", "reply"]
    assert tts.speaking is True


def test_partial_alone_does_not_speak():
    _, down, tts = _run([InterimTranscriptionFrame(text="what", user_id="u", timestamp=TS)])
    assert not any(type(f) is TextFrame for f in down)
    assert tts.speaking is False


def test_interruption_stops_tts():
    # InterruptionFrame is a SystemFrame and jumps the queue, so let the reply land first
    # (as in a real turn, where the user interrupts while TTS is already speaking).
    _, _, tts = _run([
        TranscriptionFrame(text="tell me a story", user_id="u", timestamp=TS),
        SleepFrame(sleep=0.05),
        InterruptionFrame(),
    ])
    assert tts.speaking is False


def test_same_instant_interruption_drops_stale_reply():
    # InterruptionFrame jumps the queue; StubLLM drops the stale transcript before
    # generating (or StubTTS drops a queued reply) so no stale reply plays.
    _, down, tts, llm = _run([
        TranscriptionFrame(text="tell me a story", user_id="u", timestamp=TS),
        InterruptionFrame(),
    ], with_llm=True)
    assert tts.speaking is False
    assert llm.dropped_turns + tts.dropped_replies == 1
    assert not any(type(f) is TextFrame for f in down)


def test_new_turn_after_interruption_still_speaks():
    _, _, tts, llm = _run([
        TranscriptionFrame(text="tell me a story", user_id="u", timestamp=TS),
        InterruptionFrame(),
        SleepFrame(sleep=0.05),
        TranscriptionFrame(text="actually what time is it", user_id="u", timestamp=TS),
    ], with_llm=True)
    assert tts.speaking is True and llm.dropped_turns + tts.dropped_replies == 1


def test_vad_user_started_drops_stale_pre_vad_transcript_and_reply():
    # VADUserStartedSpeakingFrame is a SystemFrame: overtakes a queued TranscriptionFrame
    # at StubLLM (preventing pre-TTS talk-over) while Turn 2 after VAD still speaks.
    _, down, tts, llm = _run([
        TranscriptionFrame(text="tell me a story", user_id="u", timestamp=TS),
        VADUserStartedSpeakingFrame(),
        SleepFrame(sleep=0.05),
        TranscriptionFrame(text="what time is it", user_id="u", timestamp=TS),
    ], with_llm=True)
    replies = [f.text for f in down if type(f) is TextFrame]
    assert llm.dropped_turns == 1
    assert replies == ["[stub-llm] what time is it"]
    assert tts.speaking is True


def test_stub_tts_stops_and_drops_stale_reply_on_vad_user_started():
    # Direct StubTTS check: active speech stops on VADUserStartedSpeakingFrame (vad_dropped=1)
    # and a stale pre-VAD reply TextFrame arriving afterward is dropped (dropped_replies=1).
    stale_src = TranscriptionFrame(text="old turn", user_id="u", timestamp=TS)
    stale_reply = TextFrame(text="[stub-llm] old turn")
    stale_reply.metadata[TURN_SRC_KEY] = stale_src.id
    live_reply = TextFrame(text="[stub-llm] active turn")
    live_reply.metadata[TURN_SRC_KEY] = stale_src.id

    tts = StubTTS()
    pipe = Pipeline([tts])
    down, _ = asyncio.run(run_test(pipe, frames_to_send=[
        live_reply,
        SleepFrame(sleep=0.05),
        VADUserStartedSpeakingFrame(),
        SleepFrame(sleep=0.02),
        stale_reply,
    ]))
    assert tts.speaking is False
    assert tts.vad_dropped == 1
    assert tts.dropped_replies == 1
    emitted_replies = [f.text for f in down if type(f) is TextFrame]
    assert emitted_replies == ["[stub-llm] active turn"]


def test_stub_llm_and_tts_reset_clears_state():
    llm = StubLLM()
    tts = StubTTS()
    tts.speaking = True
    llm.reset(cut_below_id=500)
    tts.reset(cut_below_id=500)
    assert llm.cut_below_id == 500
    assert tts.speaking is False and tts.cut_below_id == 500


def test_stub_llm_and_tts_reset_ignores_bool_negative_and_bad_metadata():
    import pytest

    llm = StubLLM()
    tts = StubTTS()
    llm.reset(cut_below_id=100)
    tts.reset(cut_below_id=100)
    for bad in (True, False, -5, None, "999", float("nan"), float("inf")):
        llm.reset(cut_below_id=bad)  # type: ignore[arg-type]
        tts.reset(cut_below_id=bad)  # type: ignore[arg-type]
    assert llm.cut_below_id == 100
    assert tts.cut_below_id == 100

    # Non-dict metadata and bool/string TURN_SRC_KEY must not crash StubTTS
    f_bool = TextFrame(text="bool src")
    f_bool.metadata[TURN_SRC_KEY] = True
    f_str = TextFrame(text="str src")
    f_str.metadata[TURN_SRC_KEY] = "not-an-int"
    f_none = TextFrame(text="none meta")
    f_none.metadata = None  # type: ignore[assignment]

    pipe = Pipeline([tts])
    down, _ = asyncio.run(run_test(pipe, frames_to_send=[f_bool, f_str, f_none]))
    emitted = [f.text for f in down if type(f) is TextFrame]
    assert emitted == ["bool src", "str src", "none meta"]
    assert tts.dropped_replies == 0


def test_build_processors_rejects_unknown_mode():
    import pytest
    from pipeline import build_processors

    with pytest.raises(ValueError, match="unknown pipeline.mode"):
        build_processors(mode="invalid_mode")
    with pytest.raises(ValueError, match="unknown pipeline.mode"):
        build_processors(mode=["pipecat"])  # type: ignore[arg-type]
    with pytest.raises(TypeError, match="emit must be callable"):
        build_processors(emit=123)  # type: ignore[arg-type]

def test_cycle569_stub_llm_non_str_text_and_dry_construct_strict_json():
    """Cycle 569: StubLLM coerces non-str frame.text to empty string instead of 'None'."""
    llm = StubLLM()
    tf = TranscriptionFrame(text="ok", user_id="u1", timestamp="0")
    tf.text = None  # type: ignore[assignment]
    txt = TextFrame(text="ok")
    txt.text = None  # type: ignore[assignment]

    pipe = Pipeline([llm])
    down, _ = asyncio.run(run_test(pipe, frames_to_send=[tf, txt]))
    replies = [f.text for f in down if type(f) is TextFrame]
    assert replies == ["[stub-llm] ", "[stub-llm] "]


def test_cycle581_stub_llm_textframe_watermark_and_turn_src_propagation():
    """Cycle 581: StubLLM drops stale plain TextFrames and stamps TURN_SRC_KEY on replies."""
    llm = StubLLM()
    tts = StubTTS()
    fresh_txt = TextFrame(text="hello")
    pipe = Pipeline([llm, tts])
    down, _ = asyncio.run(run_test(pipe, frames_to_send=[fresh_txt]))
    replies = [f for f in down if type(f) is TextFrame]
    assert len(replies) == 1
    assert replies[0].text == "[stub-llm] hello"
    assert replies[0].metadata.get(TURN_SRC_KEY) == fresh_txt.id

    # Stale plain TextFrame (overtaken by InterruptionFrame) must be dropped cleanly.
    llm2 = StubLLM()
    tts2 = StubTTS()
    stale_txt = TextFrame(text="stale")
    inter = InterruptionFrame()
    pipe2 = Pipeline([llm2, tts2])
    down2, _ = asyncio.run(run_test(pipe2, frames_to_send=[stale_txt, inter]))
    assert tts2.speaking is False
    assert llm2.dropped_turns + tts2.dropped_replies == 1
    assert not any(type(f) is TextFrame for f in down2)


def test_cycle610_stub_tts_untagged_stale_textframe_and_cancel_frame():
    """Cycle 610: StubTTS drops untagged stale TextFrames by frame.id and both StubLLM/StubTTS handle CancelFrame."""
    from pipecat.processors.frame_processor import FrameDirection
    # Untagged TextFrame created before cut_below_id must be dropped by StubTTS without speaking.
    tts = StubTTS()
    stale_untagged = TextFrame(text="pre-interruption")
    inter = InterruptionFrame()
    assert stale_untagged.id < inter.id
    tts.reset(cut_below_id=inter.id)

    async def _run_untagged():
        pushed = []

        async def _cap(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        tts.push_frame = _cap
        await tts.process_frame(stale_untagged, FrameDirection.DOWNSTREAM)
        return pushed

    pushed = asyncio.run(_run_untagged())
    assert tts.speaking is False
    assert tts.dropped_replies == 1
    assert pushed == []

    # CancelFrame clears StubTTS.speaking and advances cut_below_id on both StubLLM and StubTTS.
    llm = StubLLM()
    tts2 = StubTTS()
    tts2.speaking = True
    pre_cancel_txt = TextFrame(text="before-cancel")
    cancel = CancelFrame()
    assert pre_cancel_txt.id < cancel.id

    async def _run_cancel():
        llm_out = []
        tts_out = []

        async def _cap_llm(frame, direction=FrameDirection.DOWNSTREAM):
            llm_out.append(frame)

        async def _cap_tts(frame, direction=FrameDirection.DOWNSTREAM):
            tts_out.append(frame)

        llm.push_frame = _cap_llm
        tts2.push_frame = _cap_tts
        await llm.process_frame(cancel, FrameDirection.DOWNSTREAM)
        await tts2.process_frame(cancel, FrameDirection.DOWNSTREAM)
        await llm.process_frame(pre_cancel_txt, FrameDirection.DOWNSTREAM)
        await tts2.process_frame(pre_cancel_txt, FrameDirection.DOWNSTREAM)
        return llm_out, tts_out

    llm_out, tts_out = asyncio.run(_run_cancel())
    assert tts2.speaking is False
    assert llm.cut_below_id >= cancel.id
    assert tts2.cut_below_id >= cancel.id
    assert llm.dropped_turns == 1
    assert tts2.dropped_replies == 1
    assert [type(f) for f in llm_out] == [CancelFrame]
    assert [type(f) for f in tts_out] == [CancelFrame]



def test_cycle615_pipeline_stubs_end_frame_src_precedence_and_untagged_drop():
    import asyncio
    from pipecat.frames.frames import EndFrame, TextFrame
    from pipecat.processors.frame_processor import FrameDirection
    import pipeline as pl

    async def run():
        llm = pl.StubLLM()
        tts = pl.StubTTS()
        llm_out, tts_out = [], []

        async def push_llm(frame, direction=FrameDirection.DOWNSTREAM):
            llm_out.append(frame)

        async def push_tts(frame, direction=FrameDirection.DOWNSTREAM):
            tts_out.append(frame)

        llm.push_frame = push_llm
        tts.push_frame = push_tts

        t0 = TextFrame(text="before end")
        t0.id = 10
        await tts.process_frame(t0, FrameDirection.DOWNSTREAM)
        assert tts.speaking is True

        ef = EndFrame()
        ef.id = 50
        await llm.process_frame(ef, FrameDirection.DOWNSTREAM)
        await tts.process_frame(ef, FrameDirection.DOWNSTREAM)
        assert llm.cut_below_id == 50
        assert tts.cut_below_id == 50
        assert tts.speaking is True  # graceful EndFrame preserves completed turn status
        assert any(isinstance(f, EndFrame) for f in llm_out)
        assert any(isinstance(f, EndFrame) for f in tts_out)

        # Untagged id=None TextFrame dropped after EndFrame watermark
        tts.speaking = False
        untagged = TextFrame(text="untagged")
        untagged.id = None
        await llm.process_frame(untagged, FrameDirection.DOWNSTREAM)
        await tts.process_frame(untagged, FrameDirection.DOWNSTREAM)
        assert llm.dropped_turns == 1
        assert tts.dropped_replies == 1
        assert tts.speaking is False

        # TURN_SRC_KEY >= cut_below_id takes precedence over older frame.id
        fresh_src = TextFrame(text="fresh turn")
        fresh_src.id = 20
        fresh_src.metadata[pl.TURN_SRC_KEY] = 60
        llm_out.clear()
        tts_out.clear()
        await llm.process_frame(fresh_src, FrameDirection.DOWNSTREAM)
        replies = [f for f in llm_out if isinstance(f, TextFrame)]
        assert len(replies) == 1
        assert replies[0].metadata.get(pl.TURN_SRC_KEY) == 60
        replies[0].id = 25
        await tts.process_frame(replies[0], FrameDirection.DOWNSTREAM)
        assert tts.speaking is True
        assert any(isinstance(f, TextFrame) for f in tts_out)

    asyncio.run(run())

if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for t in tests:
        t()
        print("PASS", t.__name__)
    print(f"{len(tests)} passed")


def test_cycle639_stub_llm_idless_transcript_after_cut_and_dry_construct_mode_announce():
    """Cycle 639: id-less TranscriptionFrame is dropped after an active cut watermark and dry_construct verifies mode announce."""
    from pipecat.processors.frame_processor import FrameDirection
    from pipeline import dry_construct

    llm = StubLLM()
    llm.reset(cut_below_id=100)
    bad_tf = TranscriptionFrame(text="stale idless", user_id="u", timestamp=TS)
    bad_tf.id = None  # type: ignore[assignment]

    async def _run_idless():
        out = []

        async def _cap(frame, direction=FrameDirection.DOWNSTREAM):
            out.append(frame)

        llm.push_frame = _cap
        await llm.process_frame(bad_tf, FrameDirection.DOWNSTREAM)
        return out

    out = asyncio.run(_run_idless())
    assert llm.dropped_turns == 1
    assert [type(f) for f in out] == [TranscriptionFrame]

    res = dry_construct()
    assert res["ok"] is True
    assert res["bridge_mode_announce"] == {"type": "pipeline.mode", "mode": "pipecat"}

def test_cycle655_stub_llm_and_tts_ignore_upstream_text_and_transcription_frames():
    """Cycle 655: Upstream TextFrame/TranscriptionFrame pass through StubLLM and StubTTS without generating replies or speaking."""
    from pipecat.processors.frame_processor import FrameDirection

    llm = StubLLM()
    tts = StubTTS()
    llm.reset(cut_below_id=100)
    tts.reset(cut_below_id=100)

    up_tf = TranscriptionFrame(text="upstream transcript", user_id="u", timestamp=TS)
    up_tf.id = 10
    up_txt = TextFrame(text="upstream text")
    up_txt.id = 11

    async def _run():
        llm_out, tts_out = [], []

        async def _cap_llm(frame, direction=FrameDirection.DOWNSTREAM):
            llm_out.append((frame, direction))

        async def _cap_tts(frame, direction=FrameDirection.DOWNSTREAM):
            tts_out.append((frame, direction))

        llm.push_frame = _cap_llm
        tts.push_frame = _cap_tts
        await llm.process_frame(up_tf, FrameDirection.UPSTREAM)
        await llm.process_frame(up_txt, FrameDirection.UPSTREAM)
        await tts.process_frame(up_txt, FrameDirection.UPSTREAM)
        return llm_out, tts_out

    llm_out, tts_out = asyncio.run(_run())
    assert llm.dropped_turns == 0
    assert tts.dropped_replies == 0
    assert tts.speaking is False
    assert [(type(f), d) for f, d in llm_out] == [
        (TranscriptionFrame, FrameDirection.UPSTREAM),
        (TextFrame, FrameDirection.UPSTREAM),
    ]
    assert [(type(f), d) for f, d in tts_out] == [(TextFrame, FrameDirection.UPSTREAM)]
def test_cycle683_build_pipeline_forwards_args_and_build_worker_validates_pipeline():
    """Cycle 683: build_pipeline forwards emit/mode and build_worker rejects non-Pipeline inputs."""
    import pytest
    from pipeline import build_pipeline, build_worker
    from speak_state_bridge import SpeakStateBridge

    emitted = []
    pipe = build_pipeline(emit=emitted.append, mode="whisper_loop")
    bridges = [p for p in pipe.processors if isinstance(p, SpeakStateBridge)]
    assert len(bridges) == 1
    bridges[0].announce_mode()
    assert emitted == [{"type": "pipeline.mode", "mode": "whisper_loop"}]

    with pytest.raises(ValueError, match="unknown pipeline.mode"):
        build_pipeline(mode="bogus_mode")
    with pytest.raises(TypeError, match="emit must be callable"):
        build_pipeline(emit="not-callable")

    worker = build_worker(pipe)
    assert worker is not None
    for bad in ("not-a-pipeline", [], 123, object()):
        with pytest.raises(TypeError, match="pipeline must be a Pipeline or None"):
            build_worker(bad)

def test_cycle713_stub_llm_bounds_oversized_text_payloads():
    """Cycle 713: StubLLM clamps oversized TranscriptionFrame and TextFrame payloads to _MAX_TEXT_CHARS."""
    import asyncio
    from pipecat.frames.frames import TextFrame, TranscriptionFrame
    from pipecat.processors.frame_processor import FrameDirection
    from pipeline import StubLLM, _MAX_TEXT_CHARS

    async def run():
        llm = StubLLM()
        out = []

        async def capture(frame, direction=FrameDirection.DOWNSTREAM):
            out.append(frame)

        llm.push_frame = capture
        huge = "z" * (_MAX_TEXT_CHARS + 1024)
        await llm.process_frame(TranscriptionFrame(text=huge, user_id="u", timestamp="0"), FrameDirection.DOWNSTREAM)
        await llm.process_frame(TextFrame(text=huge), FrameDirection.DOWNSTREAM)

        replies = [f for f in out if isinstance(f, TextFrame) and not isinstance(f, TranscriptionFrame)]
        assert len(replies) == 2
        expected_len = len("[stub-llm] ") + _MAX_TEXT_CHARS
        assert len(replies[0].text) == expected_len
        assert len(replies[1].text) == expected_len

    asyncio.run(run())


def test_cycle740_pipeline_main_argv_and_strict_ok_guards(monkeypatch):
    """Cycle 740: pipeline.main() rejects str/bytes argv and requires strict ok is True."""
    import pipeline

    for bad_argv in ("--dry-construct", b"--dry-construct", bytearray(b"--dry-construct"), memoryview(b"--dry-construct")):
        assert pipeline.main(bad_argv) == 2

    monkeypatch.setattr(pipeline, "dry_construct", lambda: {"ok": 1})
    assert pipeline.main(["--dry-construct"]) == 1

    monkeypatch.setattr(pipeline, "dry_construct", lambda: "not-a-mapping")
    assert pipeline.main(["--dry-construct"]) == 1

    monkeypatch.setattr(pipeline, "dry_construct", lambda: {"ok": True})
    assert pipeline.main(["--dry-construct"]) == 0
