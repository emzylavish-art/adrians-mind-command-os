from pipecat.frames.frames import (
    InterimTranscriptionFrame, InterruptionFrame, TranscriptionFrame,
    TTSAudioRawFrame, TTSStartedFrame, TTSStoppedFrame,
)
from speak_state_bridge import BridgeState, INBOUND_TYPES, PIPELINE_MODES, SpeakStateBridge, mode_event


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


def test_disconnect_and_interruption_reset_bridge_state():
    t = [100.0]
    s = BridgeState(clock=lambda: t[0])
    s.on_speak_event({"type": "vad.speech_end"})
    ev1 = s.frame_to_inbound(TTSStartedFrame())
    assert ev1 == {"type": "tts.start", "utterance_id": "utt-1"}

    # Normal InterruptionFrame (e.g. acoustic barge-in) clears utterance_id while preserving speech_end_t
    assert s.frame_to_inbound(InterruptionFrame()) is None
    assert s.utterance_id is None
    assert s.speech_end_t == 100.0
    assert s.on_speak_event({"type": "bargein", "tts_utterance_id": "utt-1"}) is None
    assert s.stale_bargeins == 1
    assert s.frame_to_inbound(TTSAudioRawFrame(audio=b"\0\0", sample_rate=16000, num_channels=1)) is None

    # Disconnect InterruptionFrame clears both utterance_id and speech_end_t, keeping utterance_seq monotonic
    ev2 = s.frame_to_inbound(TTSStartedFrame())
    assert ev2 == {"type": "tts.start", "utterance_id": "utt-2"}
    disc = InterruptionFrame()
    disc.metadata["source"] = "disconnect"
    assert s.frame_to_inbound(disc) is None
    assert s.utterance_id is None
    assert s.speech_end_t is None
    assert s.on_speak_event({"type": "bargein", "tts_utterance_id": "utt-2"}) is None
    assert s.stale_bargeins == 2
    t[0] = 110.0
    stt = s.frame_to_inbound(TranscriptionFrame(text="hi", user_id="u2", timestamp="0"))
    assert stt == {"type": "stt.final", "text": "hi", "latency_ms": 0}
    ev3 = s.frame_to_inbound(TTSStartedFrame())
    assert ev3 == {"type": "tts.start", "utterance_id": "utt-3"}

    # Explicit reset() also clears utterance_id and speech_end_t
    s.on_speak_event({"type": "vad.speech_end"})
    s.reset()
    assert s.utterance_id is None and s.speech_end_t is None


def test_bridge_runtime_set_mode_and_mode_switch_frame():
    import asyncio
    from pipecat.processors.frame_processor import FrameDirection

    seen = []
    b = SpeakStateBridge(emit=seen.append, mode="pipecat")
    b.announce_mode()
    assert seen == [{"type": "pipeline.mode", "mode": "pipecat"}]

    # Same-mode set_mode is a no-op
    assert b.set_mode("pipecat") is False
    assert len(seen) == 1

    # Invalid mode raises ValueError
    try:
        b.set_mode("bogus")
        assert False, "expected ValueError"
    except ValueError:
        pass

    # Active utterance gets reset when switching mode
    b.state.frame_to_inbound(TTSStartedFrame())
    assert b.state.utterance_id is not None
    assert b.set_mode("whisper_loop") is True
    assert b.mode == "whisper_loop"
    assert b.state.utterance_id is None
    assert seen[-1] == {"type": "pipeline.mode", "mode": "whisper_loop"}

    # InterruptionFrame(source="mode_switch", mode="pipecat") switches mode inside a real Pipeline
    from pipecat.frames.frames import EndFrame
    from pipecat.pipeline.pipeline import Pipeline
    from pipecat.pipeline.runner import WorkerRunner
    from pipecat.pipeline.worker import PipelineWorker

    b.state.frame_to_inbound(TTSStartedFrame())
    inter = InterruptionFrame()
    inter.metadata["source"] = "mode_switch"
    inter.metadata["mode"] = "pipecat"

    async def _run_pipe():
        w = PipelineWorker(Pipeline([b]), enable_rtvi=False)
        r = WorkerRunner(handle_sigint=False)
        await r.add_workers(w)
        t = asyncio.create_task(r.run())
        await w.queue_frame(inter)
        await w.queue_frame(EndFrame())
        await asyncio.wait_for(t, timeout=5.0)

    asyncio.run(_run_pipe())
    assert b.mode == "pipecat"
    assert b.state.utterance_id is None
    assert seen[-1] == {"type": "pipeline.mode", "mode": "pipecat"}



def test_malformed_events_non_finite_clock_and_invalid_init_mode():
    # Non-dict speak events are ignored without crashing
    st = BridgeState(clock=lambda: 10.0)
    for bad in (None, "bargein", ["bargein"], 42):
        assert st.on_speak_event(bad) is None  # type: ignore[arg-type]

    # Non-finite clocks (NaN / inf / bool) never raise in mark_speech_end or _stt_latency_ms
    for bad_now in (float("nan"), float("inf"), float("-inf"), True):
        st_bad = BridgeState(clock=lambda v=bad_now: v)  # type: ignore[arg-type]
        st_bad.mark_speech_end()
        assert st_bad.speech_end_t is None
        ev = st_bad.frame_to_inbound(TranscriptionFrame(text="hi", user_id="u", timestamp="0"))
        assert ev == {"type": "stt.final", "text": "hi", "latency_ms": 0}

    # Clock returns NaN after valid mark_speech_end
    ticks = iter([5.0, float("nan"), 4.0])
    st_skew = BridgeState(clock=lambda: next(ticks))
    st_skew.mark_speech_end()
    assert st_skew._stt_latency_ms() == 0
    assert st_skew._stt_latency_ms() == 0  # backwards clock clamped to 0

    # Whitespace-only context_id falls back to utt-<seq>, non-dict metadata doesn't crash
    ev_start = st.frame_to_inbound(TTSStartedFrame(context_id="   "))
    assert ev_start == {"type": "tts.start", "utterance_id": "utt-1"}
    inter = InterruptionFrame()
    inter.metadata = "not-a-dict"  # type: ignore[assignment]
    assert st.frame_to_inbound(inter) is None
    assert st.utterance_id is None

    # Invalid mode rejected eagerly in SpeakStateBridge.__init__
    try:
        SpeakStateBridge(emit=lambda e: None, mode="bogus")
        raise AssertionError("expected ValueError")
    except ValueError:
        pass



def test_same_mode_switch_frame_resets_state_and_reset_reannounces_on_reconnect():
    import asyncio
    from pipecat.frames.frames import EndFrame
    from pipecat.pipeline.pipeline import Pipeline
    from pipecat.pipeline.runner import WorkerRunner
    from pipecat.pipeline.worker import PipelineWorker

    seen = []
    b = SpeakStateBridge(emit=seen.append, mode="pipecat", clock=lambda: 50.0)
    b.announce_mode()
    b.state.mark_speech_end()
    b.state.frame_to_inbound(TTSStartedFrame(context_id="utt-same"))
    assert b.state.utterance_id == "utt-same" and b.state.speech_end_t == 50.0

    # Same-mode mode_switch InterruptionFrame must still reset utterance/STT state
    inter = InterruptionFrame()
    inter.metadata["source"] = "mode_switch"
    inter.metadata["mode"] = "pipecat"

    async def _run_both():
        w = PipelineWorker(Pipeline([b]), enable_rtvi=False)
        r = WorkerRunner(handle_sigint=False)
        await r.add_workers(w)
        t = asyncio.create_task(r.run())
        await w.queue_frame(inter)
        # Wait until inter is processed, then simulate disconnect reset() + reconnect frame
        for _ in range(50):
            if b.state.utterance_id is None and b.state.speech_end_t is None:
                break
            await asyncio.sleep(0.01)
        assert b.state.utterance_id is None
        assert b.state.speech_end_t is None
        assert seen == [{"type": "pipeline.mode", "mode": "pipecat"}]

        # Default reset() preserves _announced; reset(reannounce=True) clears it
        b.reset()
        assert b._announced is True
        b.reset(reannounce=True)
        assert b._announced is False
        await w.queue_frame(TTSStartedFrame(context_id="utt-reconn"))
        await w.queue_frame(EndFrame())
        await asyncio.wait_for(t, timeout=5.0)

    asyncio.run(_run_both())
    assert seen == [
        {"type": "pipeline.mode", "mode": "pipecat"},
        {"type": "pipeline.mode", "mode": "pipecat"},
        {"type": "tts.start", "utterance_id": "utt-reconn"},
    ]


def test_empty_audio_frame_and_raising_clock_and_callable_validation():
    def broken_clock():
        raise RuntimeError("clock unavailable")

    st = BridgeState(clock=broken_clock)
    st.mark_speech_end()
    assert st.speech_end_t is None
    st.speech_end_t = 1.0  # force _stt_latency_ms to invoke broken_clock
    assert st._stt_latency_ms() == 0

    # Empty TTSAudioRawFrame while utterance is active must not emit tts.chunk_played
    assert st.frame_to_inbound(TTSStartedFrame(context_id="u-empty")) == {
        "type": "tts.start",
        "utterance_id": "u-empty",
    }
    assert st.frame_to_inbound(TTSAudioRawFrame(audio=b"", sample_rate=16000, num_channels=1)) is None
    assert st.frame_to_inbound(TTSAudioRawFrame(audio=b"\x00\x01", sample_rate=16000, num_channels=1)) == {
        "type": "tts.chunk_played",
        "utterance_id": "u-empty",
    }

    # Non-callable clock or emit rejected eagerly
    for fn in (
        lambda: BridgeState(clock="not-callable"),  # type: ignore[arg-type]
        lambda: SpeakStateBridge(emit=None, mode="pipecat"),  # type: ignore[arg-type]
        lambda: SpeakStateBridge(emit=lambda e: None, mode="pipecat", clock=123),  # type: ignore[arg-type]
    ):
        try:
            fn()
            raise AssertionError("expected ValueError")
        except ValueError:
            pass


def test_bargein_trims_utterance_id_and_rejects_non_string():
    st = BridgeState()
    assert st.frame_to_inbound(TTSStartedFrame(context_id="utt-trim")) == {
        "type": "tts.start",
        "utterance_id": "utt-trim",
    }
    assert st.on_speak_event({"type": "bargein", "tts_utterance_id": 99}) is None
    assert st.stale_bargeins == 1
    assert st.utterance_id == "utt-trim"

    fr = st.on_speak_event({"type": "bargein", "tts_utterance_id": "  utt-trim  "})
    assert isinstance(fr, InterruptionFrame)
    assert st.utterance_id is None



def test_cycle558_bridge_huge_int_clock_and_memoryview_guards():
    # Huge int clock or speech_end_t must not raise OverflowError
    st_huge = BridgeState(clock=lambda: 10**400)
    st_huge.mark_speech_end()
    assert st_huge.speech_end_t is None
    st_huge.speech_end_t = 10**400  # type: ignore[assignment]
    ev = st_huge.frame_to_inbound(TranscriptionFrame(text="hi", user_id="u", timestamp=""))
    assert ev == {"type": "stt.final", "text": "hi", "latency_ms": 0}

    # Released and 0-D memoryview audio buffers must be handled safely without ValueError/TypeError
    st = BridgeState()
    st.frame_to_inbound(TTSStartedFrame(context_id="utt-mv"))

    released = memoryview(bytearray(b"\x01\x02"))
    released.release()
    f_rel = TTSAudioRawFrame(audio=b"\x01\x02", sample_rate=16000, num_channels=1)
    f_rel.audio = released  # type: ignore[assignment]
    assert st.frame_to_inbound(f_rel) is None

    zero_d = memoryview(b"\x01").cast("B", shape=())
    f_0d = TTSAudioRawFrame(audio=b"\x01", sample_rate=16000, num_channels=1)
    f_0d.audio = zero_d  # type: ignore[assignment]
    assert st.frame_to_inbound(f_0d) == {"type": "tts.chunk_played", "utterance_id": "utt-mv"}

    empty_mv = memoryview(b"")
    f_empty = TTSAudioRawFrame(audio=b"\x01", sample_rate=16000, num_channels=1)
    f_empty.audio = empty_mv  # type: ignore[assignment]
    assert st.frame_to_inbound(f_empty) is None


def test_cycle582_stt_final_clears_speech_end_t():
    t = [10.0]
    s = BridgeState(clock=lambda: t[0])
    s.on_speak_event({"type": "vad.speech_end"})
    t[0] = 10.3
    ev1 = s.frame_to_inbound(TranscriptionFrame(text="first", user_id="u", timestamp=""))
    assert ev1 == {"type": "stt.final", "text": "first", "latency_ms": 300}
    assert s.speech_end_t is None
    # Subsequent turn without a new vad.speech_end must not report stale 50s latency
    t[0] = 60.3
    ev2 = s.frame_to_inbound(InterimTranscriptionFrame(text="sec", user_id="u", timestamp=""))
    ev3 = s.frame_to_inbound(TranscriptionFrame(text="second", user_id="u", timestamp=""))
    assert ev2 == {"type": "stt.partial", "text": "sec", "latency_ms": 0}
    assert ev3 == {"type": "stt.final", "text": "second", "latency_ms": 0}


def test_cycle611_cancel_frame_resets_bridge_state_without_announcing():
    import asyncio
    from pipecat.frames.frames import CancelFrame
    from pipecat.processors.frame_processor import FrameDirection

    t = [100.0]
    st = BridgeState(clock=lambda: t[0])
    st.mark_speech_end()
    assert st.frame_to_inbound(TTSStartedFrame(context_id="utt-cancel")) == {
        "type": "tts.start",
        "utterance_id": "utt-cancel",
    }
    assert st.utterance_id == "utt-cancel"
    assert st.speech_end_t == 100.0
    assert st.frame_to_inbound(CancelFrame()) is None
    assert st.utterance_id is None
    assert st.speech_end_t is None

    async def run():
        emitted = []
        pushed = []
        b = SpeakStateBridge(emit=emitted.append, mode="whisper_loop", clock=lambda: t[0])

        async def fake_push(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        b.push_frame = fake_push
        b.state.mark_speech_end()
        b.state.utterance_id = "utt-active"
        await b.process_frame(CancelFrame(), FrameDirection.DOWNSTREAM)
        assert b.state.utterance_id is None
        assert b.state.speech_end_t is None
        assert emitted == []  # CancelFrame must not spuriously announce pipeline.mode
        assert any(isinstance(f, CancelFrame) for f in pushed)

    asyncio.run(run())


def test_cycle615_speak_state_bridge_end_frame_resets_without_announcing():
    import asyncio
    from pipecat.frames.frames import EndFrame, TTSStartedFrame
    from pipecat.processors.frame_processor import FrameDirection

    t = [200.0]
    st = BridgeState(clock=lambda: t[0])
    st.mark_speech_end()
    assert st.frame_to_inbound(TTSStartedFrame(context_id="utt-end")) == {
        "type": "tts.start",
        "utterance_id": "utt-end",
    }
    assert st.utterance_id == "utt-end"
    assert st.speech_end_t == 200.0
    assert st.frame_to_inbound(EndFrame()) is None
    assert st.utterance_id is None
    assert st.speech_end_t is None

    async def run():
        emitted = []
        pushed = []
        b = SpeakStateBridge(emit=emitted.append, mode="pipecat", clock=lambda: t[0])

        async def fake_push(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        b.push_frame = fake_push
        b.state.mark_speech_end()
        b.state.utterance_id = "utt-active-end"
        await b.process_frame(EndFrame(), FrameDirection.DOWNSTREAM)
        assert b.state.utterance_id is None
        assert b.state.speech_end_t is None
        assert emitted == []  # EndFrame must not spuriously announce pipeline.mode
        assert any(isinstance(f, EndFrame) for f in pushed)

    asyncio.run(run())

def test_cycle637_set_mode_emit_failure_retries_announce_and_reset_watermark():
    import asyncio
    import pytest
    from pipecat.frames.frames import TTSStartedFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def run():
        emitted = []
        fail_next = [False]

        def flaky_emit(ev):
            if fail_next[0]:
                fail_next[0] = False
                raise RuntimeError("transient sink failure")
            emitted.append(ev)

        b = SpeakStateBridge(emit=flaky_emit, mode="pipecat")

        async def fake_push(frame, direction=FrameDirection.DOWNSTREAM):
            pass

        b.push_frame = fake_push
        b.announce_mode()
        assert emitted == [{"type": "pipeline.mode", "mode": "pipecat"}]

        # Emit fails during set_mode(): mode changes, _announced stays False, next frame retries
        fail_next[0] = True
        with pytest.raises(RuntimeError, match="transient sink failure"):
            b.set_mode("whisper_loop")
        assert b.mode == "whisper_loop"
        assert b._announced is False

        await b.process_frame(TTSStartedFrame(context_id="utt-retry"), FrameDirection.DOWNSTREAM)
        assert emitted == [
            {"type": "pipeline.mode", "mode": "pipecat"},
            {"type": "pipeline.mode", "mode": "whisper_loop"},
            {"type": "tts.start", "utterance_id": "utt-retry"},
        ]

        # Concurrent reset() during broadcast_interruption() causes handle_speak_event to return False
        started = asyncio.Event()
        release = asyncio.Event()

        async def slow_broadcast():
            started.set()
            await release.wait()

        b.broadcast_interruption = slow_broadcast
        task = asyncio.create_task(b.handle_speak_event({"type": "bargein"}))
        await asyncio.wait_for(started.wait(), timeout=1.0)
        b.reset()
        release.set()
        res = await asyncio.wait_for(task, timeout=1.0)
        assert res is False

    asyncio.run(run())

def test_cycle642_bridge_ignores_upstream_media_frames_but_handles_upstream_interruption():
    import asyncio
    from pipecat.processors.frame_processor import FrameDirection

    emitted: list[dict] = []

    async def _run():
        b = SpeakStateBridge(emit=emitted.append, mode="pipecat")
        b.push_frame = lambda frame, direction=FrameDirection.DOWNSTREAM: asyncio.sleep(0)  # type: ignore[method-assign]
        # Upstream TTS/STT frames must not emit duplicate events or mutate utterance state
        await b.process_frame(TTSStartedFrame(context_id="utt-up"), FrameDirection.UPSTREAM)
        await b.process_frame(TranscriptionFrame(text="upstream", user_id="u", timestamp="0"), FrameDirection.UPSTREAM)
        assert emitted == [{"type": "pipeline.mode", "mode": "pipecat"}]
        assert b.state.utterance_id is None

        # Downstream TTSStartedFrame starts utterance, and upstream InterruptionFrame still clears it
        await b.process_frame(TTSStartedFrame(context_id="utt-down"), FrameDirection.DOWNSTREAM)
        assert b.state.utterance_id == "utt-down"
        await b.process_frame(InterruptionFrame(), FrameDirection.UPSTREAM)
        assert b.state.utterance_id is None

    asyncio.run(_run())


def test_cycle678_reset_watermark_on_set_mode_teardown_and_emit_guard():
    import asyncio
    from pipecat.frames.frames import CancelFrame, EndFrame, InterruptionFrame, TTSStartedFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def _run():
        emitted: list[dict] = []
        b = SpeakStateBridge(emit=emitted.append, mode="pipecat")

        async def fake_push(frame, direction=FrameDirection.DOWNSTREAM):
            pass

        b.push_frame = fake_push

        # 1. set_mode() during an in-flight broadcast_interruption() invalidates stale barge-in return
        started = asyncio.Event()
        release = asyncio.Event()

        async def slow_broadcast():
            started.set()
            await release.wait()

        b.broadcast_interruption = slow_broadcast
        task = asyncio.create_task(b.handle_speak_event({"type": "bargein"}))
        await asyncio.wait_for(started.wait(), timeout=1.0)
        assert b.set_mode("whisper_loop") is True
        release.set()
        assert await asyncio.wait_for(task, timeout=1.0) is False

        # 2. EndFrame / CancelFrame / disconnect / same-mode mode_switch all advance _reset_gen
        f_disc = InterruptionFrame()
        f_disc.metadata["source"] = "disconnect"
        f_same = InterruptionFrame()
        f_same.metadata.update({"source": "mode_switch", "mode": "whisper_loop"})
        f_bad = InterruptionFrame()
        f_bad.metadata.update({"source": "mode_switch", "mode": "invalid"})
        for frame in (EndFrame(), CancelFrame(), f_disc, f_same, f_bad):
            started.clear()
            release.clear()
            task = asyncio.create_task(b.handle_speak_event({"type": "bargein"}))
            await asyncio.wait_for(started.wait(), timeout=1.0)
            await b.process_frame(frame, FrameDirection.DOWNSTREAM)
            release.set()
            assert await asyncio.wait_for(task, timeout=1.0) is False

        # 3. Mutated non-callable emit must not crash announce_mode() or process_frame()
        b2 = SpeakStateBridge(emit=emitted.append, mode="pipecat")
        b2.push_frame = fake_push
        b2.emit = None  # type: ignore[assignment]
        b2.announce_mode()
        assert b2._announced is False
        await b2.process_frame(TTSStartedFrame(context_id="utt-no-emit"), FrameDirection.DOWNSTREAM)
        assert b2.state.utterance_id == "utt-no-emit"

    asyncio.run(_run())

def test_cycle685_disconnect_and_mode_switch_do_not_spuriously_announce_old_mode():
    import asyncio
    from pipecat.frames.frames import InterruptionFrame, TTSStartedFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def _run():
        emitted: list[dict] = []

        async def fake_push(frame, direction=FrameDirection.DOWNSTREAM):
            pass

        # 1. Disconnect InterruptionFrame on an unannounced bridge must not emit pipeline.mode
        b1 = SpeakStateBridge(emit=emitted.append, mode="pipecat")
        b1.push_frame = fake_push
        b1.state.utterance_id = "utt-stale"
        f_disc = InterruptionFrame()
        f_disc.metadata["source"] = "disconnect"
        await b1.process_frame(f_disc, FrameDirection.DOWNSTREAM)
        assert emitted == []
        assert b1._announced is False
        assert b1.state.utterance_id is None

        # 2. mode_switch InterruptionFrame on an unannounced bridge must emit ONLY the new mode
        b2 = SpeakStateBridge(emit=emitted.append, mode="pipecat")
        b2.push_frame = fake_push
        f_sw = InterruptionFrame()
        f_sw.metadata.update({"source": "mode_switch", "mode": "whisper_loop"})
        await b2.process_frame(f_sw, FrameDirection.DOWNSTREAM)
        assert emitted == [{"type": "pipeline.mode", "mode": "whisper_loop"}]
        assert b2.mode == "whisper_loop"
        assert b2._announced is True

        # Subsequent normal frame does not duplicate mode announcement
        await b2.process_frame(TTSStartedFrame(context_id="utt-1"), FrameDirection.DOWNSTREAM)
        assert emitted == [
            {"type": "pipeline.mode", "mode": "whisper_loop"},
            {"type": "tts.start", "utterance_id": "utt-1"},
        ]

    asyncio.run(_run())


if __name__ == "__main__":
    import sys
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for t in tests:
        t()
        print("PASS", t.__name__)
    print(f"{len(tests)} passed")
    sys.exit(0)

def test_cycle713_bridge_bounds_and_process_frame_emit_isolation():
    """Cycle 713: oversized context_id/text/bargein target are bounded and throwing/mutating emit never drops frames."""
    import asyncio
    from pipecat.frames.frames import (
        InterimTranscriptionFrame,
        TTSStartedFrame,
        TranscriptionFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection
    from speak_state_bridge import (
        BridgeState,
        SpeakStateBridge,
        _MAX_TEXT_CHARS,
        _MAX_UTTERANCE_ID_CHARS,
    )

    state = BridgeState(clock=lambda: 1.0)
    ev_start = state.frame_to_inbound(TTSStartedFrame(context_id="x" * (_MAX_UTTERANCE_ID_CHARS + 10)))
    assert ev_start == {"type": "tts.start", "utterance_id": "utt-1"}

    # Oversized bargein target is treated as stale and does not cancel active utterance
    assert state.on_speak_event({"type": "bargein", "tts_utterance_id": "x" * (_MAX_UTTERANCE_ID_CHARS + 5)}) is None
    assert state.stale_bargeins == 1
    assert state.utterance_id == "utt-1"

    # Oversized STT partial/final text is clamped to _MAX_TEXT_CHARS
    big_text = "a" * (_MAX_TEXT_CHARS + 500)
    ev_partial = state.frame_to_inbound(InterimTranscriptionFrame(text=big_text, user_id="u", timestamp="0"))
    assert ev_partial is not None and len(ev_partial["text"]) == _MAX_TEXT_CHARS
    ev_final = state.frame_to_inbound(TranscriptionFrame(text=big_text, user_id="u", timestamp="0"))
    assert ev_final is not None and len(ev_final["text"]) == _MAX_TEXT_CHARS

    async def run():
        pushed = []
        emitted = []
        calls = [0]

        def flaky_mutating_emit(ev):
            calls[0] += 1
            ev["mutated"] = True
            if calls[0] <= 2:
                raise RuntimeError("sink down")
            emitted.append(ev)

        bridge = SpeakStateBridge(emit=flaky_mutating_emit, mode="pipecat")

        async def fake_push(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        bridge.push_frame = fake_push

        # First frame: both announce_mode() and tts.start emit throw -> frame still pushed, _announced stays False
        f1 = TTSStartedFrame(context_id="utt-ok")
        await bridge.process_frame(f1, FrameDirection.DOWNSTREAM)
        assert pushed == [f1]
        assert bridge._announced is False
        assert bridge.emit_errors == 2

        # Second frame: emit recovers -> retries announce_mode() and emits stt.final
        f2 = TranscriptionFrame(text="hello", user_id="u", timestamp="0")
        await bridge.process_frame(f2, FrameDirection.DOWNSTREAM)
        assert pushed == [f1, f2]
        assert bridge._announced is True
        assert [e["type"] for e in emitted] == ["pipeline.mode", "stt.final"]

    asyncio.run(run())

def test_cycle723_bridge_control_char_ids_and_mode_switch_emit_isolation():
    """Cycle 723: control-char utterance IDs are rejected and mode_switch emit errors never drop frames."""
    import asyncio
    from pipecat.frames.frames import InterruptionFrame, TTSStartedFrame, TranscriptionFrame
    from pipecat.processors.frame_processor import FrameDirection
    from speak_state_bridge import BridgeState, SpeakStateBridge

    state = BridgeState(clock=lambda: 1.0)
    ev = state.frame_to_inbound(TTSStartedFrame(context_id="utt-bad\x00id"))
    assert ev == {"type": "tts.start", "utterance_id": "utt-1"}
    ev2 = state.frame_to_inbound(TTSStartedFrame(context_id="utt-newline\n"))
    assert ev2 == {"type": "tts.start", "utterance_id": "utt-2"}

    # Control-char bargein target is treated as stale and does not cancel active utterance
    assert state.on_speak_event({"type": "bargein", "tts_utterance_id": "utt-2\x00"}) is None
    assert state.stale_bargeins == 1
    assert state.utterance_id == "utt-2"

    async def run():
        pushed = []
        emitted = []
        fail_next = [True]

        def flaky_emit(e):
            if fail_next[0]:
                fail_next[0] = False
                raise RuntimeError("sink down on mode_switch")
            emitted.append(e)

        bridge = SpeakStateBridge(emit=flaky_emit, mode="pipecat")

        async def fake_push(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        bridge.push_frame = fake_push

        sw = InterruptionFrame()
        sw.metadata = {"source": "mode_switch", "mode": "whisper_loop"}
        await bridge.process_frame(sw, FrameDirection.DOWNSTREAM)
        assert sw in pushed
        assert bridge.mode == "whisper_loop"
        assert bridge._announced is False
        assert bridge.emit_errors == 1

        # Next frame retries announce_mode for whisper_loop and emits stt.final
        f2 = TranscriptionFrame(text="ok", user_id="u", timestamp="0")
        await bridge.process_frame(f2, FrameDirection.DOWNSTREAM)
        assert [f for f in pushed if f in (sw, f2)] == [sw, f2]
        assert bridge._announced is True
        assert emitted[0] == {"type": "pipeline.mode", "mode": "whisper_loop"}
        assert emitted[1]["type"] == "stt.final"

    asyncio.run(run())


def test_cycle740_bridge_accepts_readonly_mapping_events_and_metadata():
    """Cycle 740: SpeakStateBridge/BridgeState accept read-only Mapping events and frame metadata."""
    import asyncio
    from types import MappingProxyType
    from pipecat.frames.frames import InterruptionFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def run():
        emitted: list[dict] = []
        bridge = SpeakStateBridge(emit=emitted.append, mode="pipecat")
        pushed = []

        async def fake_push(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        bridge.push_frame = fake_push
        bridge.state.utterance_id = "utt-ro-1"

        # Read-only Mapping bargein event interrupts active utterance
        assert await bridge.handle_speak_event(
            MappingProxyType({"type": "bargein", "tts_utterance_id": "utt-ro-1"})
        ) is True
        assert bridge.state.utterance_id is None

        # Read-only Mapping metadata on InterruptionFrame triggers mode_switch
        sw = InterruptionFrame()
        sw.metadata = MappingProxyType({"source": "mode_switch", "mode": "xai_realtime"})
        await bridge.process_frame(sw, FrameDirection.DOWNSTREAM)
        assert bridge.mode == "xai_realtime"
        assert emitted[-1] == {"type": "pipeline.mode", "mode": "xai_realtime"}

    asyncio.run(run())
