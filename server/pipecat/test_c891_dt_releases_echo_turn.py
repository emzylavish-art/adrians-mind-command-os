import asyncio


def _run(monkeypatch, flag):
    from pipecat.frames.frames import InputAudioRawFrame, VADUserStoppedSpeakingFrame
    from pipecat.processors.frame_processor import FrameDirection
    from ws_server import AcousticBargeIn, BotSpeechMonitor

    if flag:
        monkeypatch.setenv("VS_ACOUSTIC_DT_RELEASES_ECHO_TURN", "1")
    else:
        monkeypatch.delenv("VS_ACOUSTIC_DT_RELEASES_ECHO_TURN", raising=False)
    mon = BotSpeechMonitor()
    mon.speaking = True
    bi = AcousticBargeIn(mon, fast_dt_frames=3, fast_dt_min_rms=3500.0)
    bi.drop_echo_turn = True
    pushed = []

    async def _cap(frame, direction=FrameDirection.DOWNSTREAM):
        pushed.append(frame)

    bi.push_frame = _cap  # type: ignore[method-assign]

    async def _go():
        bi._hold_echo_turn()  # VAD start held as echo (vad_empty_dt_suppressed path)
        for rms in (5000.0, 5000.0, 5000.0):
            f = InputAudioRawFrame(audio=b"\x00\x00" * 320, sample_rate=16000, num_channels=1)
            f.metadata["vs_dt_rms"] = rms
            await bi.process_frame(f, FrameDirection.DOWNSTREAM)
        await bi.process_frame(VADUserStoppedSpeakingFrame(), FrameDirection.DOWNSTREAM)

    asyncio.run(_go())
    stops = [fr for fr in pushed if isinstance(fr, VADUserStoppedSpeakingFrame)]
    return bi, stops


def test_default_off_still_drops_held_turn(monkeypatch):
    bi, stops = _run(monkeypatch, False)
    assert bi.fast_dt_bargeins == 1 and bi.echo_turns_dropped == 1 and bi.echo_turns_released == 0
    assert stops and stops[-1].metadata.get("vs_echo_turn") is True


def test_opt_in_dt_fast_releases_held_turn(monkeypatch):
    bi, stops = _run(monkeypatch, True)
    assert bi.fast_dt_bargeins == 1 and bi.echo_turns_released == 1 and bi.echo_turns_dropped == 0
    assert stops and not stops[-1].metadata.get("vs_echo_turn")
