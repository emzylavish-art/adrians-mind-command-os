"""Cycle 866: residual/mic dB history logged with VAD emits (diagnostic only)."""
import asyncio


def test_res_db_summary_empty_and_filled():
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection
    from ws_server import AcousticBargeIn, BotSpeechMonitor

    mon = BotSpeechMonitor()
    mon.speaking = True
    bi = AcousticBargeIn(mon, fast_dt_frames=3, fast_dt_min_rms=3500.0)

    async def _cap(frame, direction=FrameDirection.DOWNSTREAM):
        pass

    bi.push_frame = _cap  # type: ignore[method-assign]
    assert bi.res_db_summary() == "res_db_n=0"
    for v in (-20.0, -10.0, "bad", float("nan")):
        f = InputAudioRawFrame(audio=b"\x00\x00" * 320, sample_rate=16000, num_channels=1)
        f.metadata["vs_res_db"] = v
        asyncio.run(bi.process_frame(f, FrameDirection.DOWNSTREAM))
    assert bi.res_db_summary() == "res_db_n=2 res_db_mean=-15.0 res_db_max=-10.0"


def test_res_db_hist_bounded():
    from ws_server import AcousticBargeIn, BotSpeechMonitor

    bi = AcousticBargeIn(BotSpeechMonitor(), fast_dt_frames=3, fast_dt_min_rms=3500.0)
    for i in range(40):
        bi._res_db_hist.append(float(-i))
    assert bi.res_db_summary().startswith("res_db_n=15 ")

def test_res_db_collected_without_fast_dt():
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection
    from ws_server import AcousticBargeIn, BotSpeechMonitor

    mon = BotSpeechMonitor()
    mon.speaking = True
    bi = AcousticBargeIn(mon, fast_dt_frames=0)

    async def _cap(frame, direction=FrameDirection.DOWNSTREAM):
        pass

    bi.push_frame = _cap  # type: ignore[method-assign]
    f = InputAudioRawFrame(audio=b"\x00\x00" * 320, sample_rate=16000, num_channels=1)
    f.metadata["vs_res_db"] = -7.0
    asyncio.run(bi.process_frame(f, FrameDirection.DOWNSTREAM))
    assert bi.res_db_summary() == "res_db_n=1 res_db_mean=-7.0 res_db_max=-7.0"
