"""Cycle 864: opt-in hold for VAD barge-ins with empty dt history right after a bot (re)start."""
import asyncio
import time


def _setup(monkeypatch, ms):
    from pipecat.processors.frame_processor import FrameDirection
    from ws_server import AcousticBargeIn, BotSpeechMonitor

    for k in ("VS_ACOUSTIC_VAD_MIN_DT_RMS", "VS_ACOUSTIC_VAD_STALE_DT_MS", "VS_ACOUSTIC_VAD_EMPTY_DT_RESTART_MS"):
        monkeypatch.delenv(k, raising=False)
    if ms is not None:
        monkeypatch.setenv("VS_ACOUSTIC_VAD_EMPTY_DT_RESTART_MS", str(ms))
    mon = BotSpeechMonitor()
    mon.speaking = True
    bi = AcousticBargeIn(mon, fast_dt_frames=3, fast_dt_min_rms=3500.0)
    pushed = []

    async def _cap(frame, direction=FrameDirection.DOWNSTREAM):
        pushed.append(frame)

    bi.push_frame = _cap  # type: ignore[method-assign]
    return mon, bi, pushed


async def _bot_start(bi):
    from pipecat.frames.frames import BotStartedSpeakingFrame
    from pipecat.processors.frame_processor import FrameDirection

    await bi.process_frame(BotStartedSpeakingFrame(), FrameDirection.UPSTREAM)


async def _vad(bi):
    from pipecat.frames.frames import VADUserStartedSpeakingFrame
    from pipecat.processors.frame_processor import FrameDirection

    await bi.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)


def test_cycle864_default_off(monkeypatch):
    async def _run():
        mon, bi, _ = _setup(monkeypatch, None)
        await _bot_start(bi)
        await _vad(bi)
        assert bi.bargeins == 1 and bi.vad_empty_dt_suppressed == 0

    asyncio.run(_run())


def test_cycle864_holds_vad_right_after_restart(monkeypatch):
    async def _run():
        mon, bi, _ = _setup(monkeypatch, 300)
        await _bot_start(bi)
        await _vad(bi)
        assert bi.bargeins == 0 and bi.vad_empty_dt_suppressed == 1 and mon.speaking is True

    asyncio.run(_run())


def test_cycle864_fires_after_window(monkeypatch):
    async def _run():
        mon, bi, _ = _setup(monkeypatch, 300)
        await _bot_start(bi)
        bi._bot_start_t = time.perf_counter() - 0.7  # real dt_n=0 barge-ins came 693-1365 ms after bot start
        await _vad(bi)
        assert bi.bargeins == 1 and bi.vad_empty_dt_suppressed == 0

    asyncio.run(_run())
