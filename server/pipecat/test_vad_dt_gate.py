"""Cycle 835: VAD-triggered barge-in logs recent dt peak and can be gated on near-end residual energy (opt-in)."""

import asyncio


def _setup(monkeypatch, min_rms=None):
    from pipecat.processors.frame_processor import FrameDirection
    from ws_server import AcousticBargeIn, BotSpeechMonitor

    monkeypatch.delenv("VS_ACOUSTIC_VAD_MIN_DT_RMS", raising=False)
    if min_rms is not None:
        monkeypatch.setenv("VS_ACOUSTIC_VAD_MIN_DT_RMS", str(min_rms))
    mon = BotSpeechMonitor()
    mon.speaking = True
    bi = AcousticBargeIn(mon, fast_dt_frames=3, fast_dt_min_rms=3500.0)
    pushed = []

    async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
        pushed.append(frame)

    bi.push_frame = _capture  # type: ignore[method-assign]
    return mon, bi, pushed


async def _feed(bi, rms_values):
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    for rms in rms_values:
        f = InputAudioRawFrame(audio=b"\x00\x00" * 320, sample_rate=16000, num_channels=1)
        f.metadata["vs_dt_rms"] = rms
        await bi.process_frame(f, FrameDirection.DOWNSTREAM)


async def _vad(bi):
    from pipecat.frames.frames import VADUserStartedSpeakingFrame
    from pipecat.processors.frame_processor import FrameDirection

    await bi.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)


def test_default_off_vad_still_interrupts_and_records_peak(monkeypatch):
    from pipecat.frames.frames import InterruptionFrame, VADUserStartedSpeakingFrame

    async def _run():
        mon, bi, pushed = _setup(monkeypatch)
        assert bi.vad_min_dt_rms == 0.0
        await _feed(bi, [100.0, 300.0, 200.0])
        await _vad(bi)
        assert bi.bargeins == 1 and bi.vad_suppressed == 0
        assert mon.speaking is False
        assert any(isinstance(f, InterruptionFrame) for f in pushed)
        assert any(isinstance(f, VADUserStartedSpeakingFrame) for f in pushed)
        assert bi.vad_dt_peaks == [300.0]

    asyncio.run(_run())


def test_gate_suppresses_low_residual_vad(monkeypatch):
    from pipecat.frames.frames import InterruptionFrame, VADUserStartedSpeakingFrame

    async def _run():
        mon, bi, pushed = _setup(monkeypatch, 800)
        await _feed(bi, [100.0, 300.0, 200.0])
        await _vad(bi)
        assert bi.bargeins == 0 and bi.vad_suppressed == 1
        assert mon.speaking is True
        assert not any(isinstance(f, InterruptionFrame) for f in pushed)
        assert any(isinstance(f, VADUserStartedSpeakingFrame) for f in pushed)

    asyncio.run(_run())


def test_gate_allows_soft_speech_with_residual(monkeypatch):
    async def _run():
        mon, bi, pushed = _setup(monkeypatch, 800)
        await _feed(bi, [500.0, 1500.0, 900.0])  # below fast-dt 3500, above gate floor
        await _vad(bi)
        assert bi.bargeins == 1 and bi.vad_suppressed == 0 and mon.speaking is False

    asyncio.run(_run())


def test_gate_never_suppresses_without_samples(monkeypatch):
    async def _run():
        mon, bi, pushed = _setup(monkeypatch, 800)
        await _vad(bi)
        assert bi.recent_dt_peak() is None
        assert bi.bargeins == 1 and bi.vad_suppressed == 0

    asyncio.run(_run())


def test_window_excludes_old_samples(monkeypatch):
    async def _run():
        mon, bi, pushed = _setup(monkeypatch, 800)
        await _feed(bi, [2000.0])
        t_last = bi._dt_hist[-1][0]
        assert bi.recent_dt_peak(now=t_last + 0.1) == 2000.0
        assert bi.recent_dt_peak(now=t_last + 1.0) is None

    asyncio.run(_run())


def test_bad_env_falls_back_to_off(monkeypatch):
    for bad in ("junk", "-5", "nan", "inf"):
        mon, bi, pushed = _setup(monkeypatch, bad)
        assert bi.vad_min_dt_rms == 0.0


def test_dt_hist_age_ms(monkeypatch):
    async def _run():
        mon, bi, pushed = _setup(monkeypatch)
        assert bi.dt_hist_age_ms() is None
        bi._dt_hist.append((10.0, 500.0))
        assert bi.dt_hist_age_ms(now=10.25) == 250.0
        assert bi.dt_hist_age_ms(now=9.0) == 0.0
        bi._dt_hist.clear()
        assert bi.dt_hist_age_ms() is None

    asyncio.run(_run())


def _setup_stale(monkeypatch, age_ms):
    monkeypatch.setenv("VS_ACOUSTIC_VAD_STALE_DT_MS", str(age_ms))
    return _setup(monkeypatch)


def test_cycle851_stale_gate_default_off(monkeypatch):
    monkeypatch.delenv("VS_ACOUSTIC_VAD_STALE_DT_MS", raising=False)

    async def _run():
        mon, bi, pushed = _setup(monkeypatch)
        assert bi.vad_stale_dt_ms == 0.0
        await _vad(bi)
        assert bi.bargeins == 1 and bi.vad_stale_suppressed == 0

    asyncio.run(_run())


def test_cycle851_stale_gate_suppresses_stale_history(monkeypatch):
    from pipecat.frames.frames import InterruptionFrame, VADUserStartedSpeakingFrame

    async def _run():
        mon, bi, pushed = _setup_stale(monkeypatch, 500)
        await _feed(bi, [100.0])
        t0, v = bi._dt_hist[-1]
        bi._dt_hist[-1] = (t0 - 0.9, v)  # newest sample 900 ms old, outside the peak window
        await _vad(bi)
        assert bi.vad_stale_suppressed == 1 and bi.bargeins == 0
        assert mon.speaking is True
        assert not any(isinstance(f, InterruptionFrame) for f in pushed)
        assert any(isinstance(f, VADUserStartedSpeakingFrame) for f in pushed)

    asyncio.run(_run())


def test_cycle851_stale_gate_keeps_empty_history_bargein(monkeypatch):
    from pipecat.frames.frames import InterruptionFrame

    async def _run():
        mon, bi, pushed = _setup_stale(monkeypatch, 500)
        await _vad(bi)  # dt_n=0: real user barge-ins in c843/c845/c850 looked like this
        assert bi.bargeins == 1 and bi.vad_stale_suppressed == 0
        assert any(isinstance(f, InterruptionFrame) for f in pushed)

    asyncio.run(_run())


def test_cycle851_stale_gate_keeps_fresh_peak(monkeypatch):
    async def _run():
        mon, bi, pushed = _setup_stale(monkeypatch, 500)
        await _feed(bi, [5260.0])
        await _vad(bi)
        assert bi.bargeins == 1 and bi.vad_stale_suppressed == 0

    asyncio.run(_run())

def _setup_peak(monkeypatch, peak_min):
    if peak_min is None:
        monkeypatch.delenv("VS_ACOUSTIC_FAST_DT_PEAK_MIN", raising=False)
    else:
        monkeypatch.setenv("VS_ACOUSTIC_FAST_DT_PEAK_MIN", str(peak_min))
    return _setup(monkeypatch)


def test_cycle856_fast_dt_peak_default_off(monkeypatch):
    async def _run():
        mon, bi, pushed = _setup_peak(monkeypatch, None)
        assert bi.fast_dt_peak_min == 0.0
        await _feed(bi, [4000.0, 4500.0, 4939.0])
        assert bi.fast_dt_bargeins == 1 and bi.fast_dt_peak_suppressed == 0

    asyncio.run(_run())


def test_cycle856_fast_dt_peak_holds_weak_echo(monkeypatch):
    async def _run():
        mon, bi, pushed = _setup_peak(monkeypatch, 5400)
        await _feed(bi, [4000.0, 4500.0, 4939.0, 4200.0, 100.0, 100.0])
        assert bi.fast_dt_bargeins == 0 and bi.bargeins == 0
        assert bi.fast_dt_peak_suppressed == 1
        assert mon.speaking is True

    asyncio.run(_run())


def test_cycle856_fast_dt_peak_fires_on_strong_frame(monkeypatch):
    from pipecat.frames.frames import InterruptionFrame

    async def _run():
        mon, bi, pushed = _setup_peak(monkeypatch, 5400)
        await _feed(bi, [3600.0, 6000.0, 4000.0])
        assert bi.fast_dt_bargeins == 1 and bi.fast_dt_peak_suppressed == 0
        assert any(isinstance(f, InterruptionFrame) for f in pushed)
        assert mon.speaking is False

    asyncio.run(_run())


def test_cycle856_fast_dt_peak_late_strong_frame_fires(monkeypatch):
    async def _run():
        mon, bi, pushed = _setup_peak(monkeypatch, 5400)
        await _feed(bi, [4000.0, 4000.0, 4000.0, 4000.0])
        assert bi.fast_dt_bargeins == 0 and bi.fast_dt_peak_suppressed == 1
        await _feed(bi, [7000.0])
        assert bi.fast_dt_bargeins == 1 and mon.speaking is False

    asyncio.run(_run())


def test_cycle857_c855_d_r6_echo_shape_blocked(monkeypatch):
    # Shape replay of the c855 D r6 echo false barge-in. The log kept only the span
    # summary (strong=3, max_streak=3, max_rms=4939, min_rms=3500), not per-frame
    # values, so this is a synthetic sequence matching that summary.
    async def _run():
        mon, bi, pushed = _setup_peak(monkeypatch, 5400)
        await _feed(bi, [3600.0, 4200.0, 4939.0, 900.0, 600.0, 300.0])
        assert bi.fast_dt_bargeins == 0 and bi.fast_dt_peak_suppressed >= 1
        assert mon.speaking is True

    asyncio.run(_run())


def test_cycle857_lowest_real_dt_fast_peak_still_fires(monkeypatch):
    # Lowest real dt_fast span peak in the c847-c855 survey was 5995.
    async def _run():
        mon, bi, pushed = _setup_peak(monkeypatch, 5400)
        await _feed(bi, [3600.0, 4500.0, 5995.0])
        assert bi.fast_dt_bargeins == 1 and mon.speaking is False

    asyncio.run(_run())
