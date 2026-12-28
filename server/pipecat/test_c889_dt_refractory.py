import asyncio


def _feed(bi, rmses):
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def _go():
        for rms in rmses:
            f = InputAudioRawFrame(audio=b"\x00\x00" * 320, sample_rate=16000, num_channels=1)
            f.metadata["vs_dt_rms"] = rms
            await bi.process_frame(f, FrameDirection.DOWNSTREAM)

    asyncio.run(_go())


def _make(monkeypatch, refractory):
    from pipecat.processors.frame_processor import FrameDirection
    from ws_server import AcousticBargeIn, BotSpeechMonitor

    if refractory is None:
        monkeypatch.delenv("VS_ACOUSTIC_DT_REFRACTORY_MS", raising=False)
    else:
        monkeypatch.setenv("VS_ACOUSTIC_DT_REFRACTORY_MS", refractory)
    mon = BotSpeechMonitor()
    mon.speaking = True
    bi = AcousticBargeIn(mon, fast_dt_frames=3, fast_dt_min_rms=3500.0)
    pushed = []

    async def _cap(frame, direction=FrameDirection.DOWNSTREAM):
        pushed.append(frame)

    bi.push_frame = _cap  # type: ignore[method-assign]
    return mon, bi


def test_default_off_allows_back_to_back_emits(monkeypatch):
    mon, bi = _make(monkeypatch, None)
    assert bi.fast_dt_refractory_ms == 0.0
    _feed(bi, [5000.0] * 3)
    mon.speaking = True  # a chunk that started just before the cut re-arms speaking
    _feed(bi, [5000.0] * 3)
    assert bi.fast_dt_bargeins == 2 and bi.fast_dt_refractory_held == 0


def test_refractory_holds_second_emit(monkeypatch):
    mon, bi = _make(monkeypatch, "300")
    _feed(bi, [5000.0] * 3)
    mon.speaking = True
    _feed(bi, [5000.0] * 3)
    assert bi.fast_dt_bargeins == 1 and bi.fast_dt_refractory_held == 1


def test_refractory_expires(monkeypatch):
    mon, bi = _make(monkeypatch, "300")
    _feed(bi, [5000.0] * 3)
    bi._last_dt_fast_t -= 0.5  # 500 ms later
    mon.speaking = True
    _feed(bi, [5000.0] * 3)
    assert bi.fast_dt_bargeins == 2 and bi.fast_dt_refractory_held == 0
