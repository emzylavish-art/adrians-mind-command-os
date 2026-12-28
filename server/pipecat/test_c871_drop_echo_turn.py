"""Cycle 871: opt-in VS_ACOUSTIC_DROP_ECHO_TURN swallows a VAD segment held as echo (start + matching stop)."""
import asyncio


def _setup(monkeypatch, drop):
    from pipecat.processors.frame_processor import FrameDirection
    from ws_server import AcousticBargeIn, BotSpeechMonitor

    for k in ("VS_ACOUSTIC_VAD_MIN_DT_RMS", "VS_ACOUSTIC_VAD_STALE_DT_MS", "VS_ACOUSTIC_DROP_ECHO_TURN"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("VS_ACOUSTIC_VAD_EMPTY_DT_RESTART_MS", "300")
    if drop is not None:
        monkeypatch.setenv("VS_ACOUSTIC_DROP_ECHO_TURN", drop)
    mon = BotSpeechMonitor()
    mon.speaking = True
    bi = AcousticBargeIn(mon, fast_dt_frames=3, fast_dt_min_rms=3500.0)
    pushed = []

    async def _cap(frame, direction=FrameDirection.DOWNSTREAM):
        pushed.append(frame)

    bi.push_frame = _cap  # type: ignore[method-assign]
    return mon, bi, pushed


async def _segment(bi):
    from pipecat.frames.frames import BotStartedSpeakingFrame, VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame
    from pipecat.processors.frame_processor import FrameDirection

    await bi.process_frame(BotStartedSpeakingFrame(), FrameDirection.UPSTREAM)
    await bi.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
    await bi.process_frame(VADUserStoppedSpeakingFrame(), FrameDirection.DOWNSTREAM)


def _vad_names(pushed):
    return [type(f).__name__ for f in pushed if type(f).__name__.startswith("VADUser")]


def test_cycle871_default_off_passes_held_segment(monkeypatch):
    async def _run():
        mon, bi, pushed = _setup(monkeypatch, None)
        await _segment(bi)
        assert bi.vad_empty_dt_suppressed == 1 and bi.echo_turns_dropped == 0
        assert _vad_names(pushed) == ["VADUserStartedSpeakingFrame", "VADUserStoppedSpeakingFrame"]

    asyncio.run(_run())


def test_cycle871_drops_held_segment(monkeypatch):
    async def _run():
        mon, bi, pushed = _setup(monkeypatch, "1")
        await _segment(bi)
        assert bi.vad_empty_dt_suppressed == 1 and bi.echo_turns_dropped == 1 and bi.bargeins == 0
        # cycle 874: frames flow; the stop is tagged so the STT discards the segment
        assert _vad_names(pushed) == ["VADUserStartedSpeakingFrame", "VADUserStoppedSpeakingFrame"] and mon.speaking is True
        assert pushed[-1].metadata.get("vs_echo_turn") is True

    asyncio.run(_run())


def test_cycle871_next_real_segment_passes(monkeypatch):
    async def _run():
        from pipecat.frames.frames import VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame
        from pipecat.processors.frame_processor import FrameDirection

        mon, bi, pushed = _setup(monkeypatch, "1")
        await _segment(bi)
        mon.speaking = False  # bot finished; user speaks a real turn
        await bi.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
        await bi.process_frame(VADUserStoppedSpeakingFrame(), FrameDirection.DOWNSTREAM)
        assert bi.echo_turns_dropped == 1
        assert _vad_names(pushed)[-2:] == ["VADUserStartedSpeakingFrame", "VADUserStoppedSpeakingFrame"]
        assert not pushed[-1].metadata.get("vs_echo_turn")

    asyncio.run(_run())


def test_cycle871_unheld_bargein_not_dropped(monkeypatch):
    async def _run():
        import time
        from pipecat.frames.frames import BotStartedSpeakingFrame, VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame
        from pipecat.processors.frame_processor import FrameDirection

        mon, bi, pushed = _setup(monkeypatch, "1")
        await bi.process_frame(BotStartedSpeakingFrame(), FrameDirection.UPSTREAM)
        bi._bot_start_t = time.perf_counter() - 0.7
        await bi.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
        await bi.process_frame(VADUserStoppedSpeakingFrame(), FrameDirection.DOWNSTREAM)
        assert bi.bargeins == 1 and bi.echo_turns_dropped == 0
        assert _vad_names(pushed) == ["VADUserStoppedSpeakingFrame"] or "VADUserStoppedSpeakingFrame" in _vad_names(pushed)

    asyncio.run(_run())
