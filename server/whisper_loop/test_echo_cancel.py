import numpy as np
from echo_cancel import PlaybackRef, EchoCancelIn
from echo_guard import SR


def test_playback_ref_clock_and_cut():
    ref = PlaybackRef(clock=lambda: 0.0)
    ref.write((np.ones(SR // 10, dtype=np.int16) * 1000).tobytes(), SR, now=1.0)   # plays 1.0-1.1
    ref.write((np.ones(SR // 10, dtype=np.int16) * 2000).tobytes(), SR, now=1.0)   # queued 1.1-1.2
    y = ref.read(1.2, int(0.3 * SR))   # 0.9-1.2
    assert y[: int(0.1 * SR)].max() == 0 and y[int(0.15 * SR)] == 1000 and y[-1] == 2000
    ref.cut(now=1.15)
    y = ref.read(1.2, int(0.3 * SR))
    assert y[-1] == 0 and y[int(0.15 * SR)] == 1000


def test_echo_cancel_removes_played_audio():
    clock = {"t": 0.0}
    ref = PlaybackRef(clock=lambda: clock["t"])
    rng = np.random.default_rng(3)
    bot = (rng.standard_normal(SR * 2) * 3000).astype(np.int16)
    ref.write(bot.tobytes(), SR, now=0.0)
    ec = EchoCancelIn(ref, taps_ms=20)
    echo = np.concatenate([np.zeros(80), bot[:-80].astype(np.float64)]) * 0.3
    # drive the core directly (avoid pipecat setup): same math the processor runs
    for i in range(0, SR * 2, 320):
        t = (i + 320) / SR
        r = ref.read(t, 320)
        e = ec.guard.process(echo[i:i + 320], r)
    assert np.sqrt((e ** 2).mean()) < 0.2 * np.sqrt((echo[-320:] ** 2).mean())


def test_res_suppresses_echo_only_frames():
    import asyncio
    import numpy as np
    from pipecat.frames.frames import InputAudioRawFrame
    import asyncio
    from pipecat.processors.frame_processor import FrameDirection
    from echo_cancel import EchoCancelIn, PlaybackRef
    rng = np.random.default_rng(3)
    ref = PlaybackRef(clock=lambda: 0.0)
    x = rng.normal(0, 4000, 16000).astype(np.int16)
    ref.write(x.tobytes(), 16000, now=0.0)
    ec = EchoCancelIn(ref, taps_ms=120, dual=False, res_k=2.0)
    out = []
    async def push(f, d): out.append(f)
    ec.push_frame = push
    async def go():
        for n in range(40):
            seg = x[n * 320:(n + 1) * 320].astype(np.float64) * 0.25
            f = InputAudioRawFrame(audio=seg.astype(np.int16).tobytes(), sample_rate=16000, num_channels=1)
            f.metadata["capture_end_t"] = (n + 1) * 0.02
            await EchoCancelIn.process_frame(ec, f, FrameDirection.DOWNSTREAM)
    asyncio.run(go())
    assert ec.suppressed > 0


def test_corr_gate_hits_echo_not_user():
    import asyncio
    import numpy as np
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection
    from echo_cancel import EchoCancelIn, PlaybackRef
    rng = np.random.default_rng(5)
    ref = PlaybackRef(clock=lambda: 0.0)
    x = rng.normal(0, 4000, 32000)
    ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
    d = 960  # 60 ms echo delay
    echo = np.concatenate([np.zeros(d), x[:-d]]) * 0.25
    user = rng.normal(0, 3000, 32000)
    def feed(sig, n0, n1):
        ec = EchoCancelIn(ref, res_rho=0.85)
        async def push(f, dd): pass
        ec.push_frame = push
        async def go():
            for n in range(n0, n1):
                f = InputAudioRawFrame(audio=np.clip(sig[n * 320:(n + 1) * 320], -32768, 32767).astype(np.int16).tobytes(),
                                       sample_rate=16000, num_channels=1)
                f.metadata["capture_end_t"] = (n + 1) * 0.02
                await EchoCancelIn.process_frame(ec, f, FrameDirection.DOWNSTREAM)
        asyncio.run(go()); return ec
    e1 = feed(echo, 0, 60); e2 = feed(user + 0.05 * echo, 0, 60)
    assert e1.corr_gated >= 30 and e1.last_lag == d
    assert e2.corr_gated == 0


def test_level_gate_hits_reverb_echo_not_loud_user():
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection
    rng = np.random.default_rng(11)
    ref = PlaybackRef(clock=lambda: 0.0)
    x = rng.normal(0, 4000, 32000)
    ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
    d = 960  # 60 ms echo delay
    n_ir = int(16000 * 0.4)
    t = np.arange(n_ir) / 16000.0
    tail = np.random.default_rng(77).normal(0, 1, n_ir) * 10 ** (-3 * t / 0.4)
    tail[0] = 0.0
    tail *= 0.7 / np.sqrt((tail ** 2).sum())
    tail[0] = 0.7
    ir = tail / np.sqrt((tail ** 2).sum())
    echo = 0.25 * np.convolve(np.concatenate([np.zeros(d), x[:-d]]), ir)[:len(x)]
    loud_user = rng.normal(0, 8000, 32000)

    ec = EchoCancelIn(ref, level_k=4.0, level_tau_ms=60.0, level_lag_ms=60.0, res_gain=0.0)
    async def push(f, dd): pass
    ec.push_frame = push

    async def run_frames(sig, n0, n1):
        before = ec.level_gated
        for n in range(n0, n1):
            f = InputAudioRawFrame(
                audio=np.clip(sig[n * 320:(n + 1) * 320], -32768, 32767).astype(np.int16).tobytes(),
                sample_rate=16000, num_channels=1,
            )
            f.metadata["capture_end_t"] = (n + 1) * 0.02
            await EchoCancelIn.process_frame(ec, f, FrameDirection.DOWNSTREAM)
        return ec.level_gated - before

    async def go():
        gated_echo = await run_frames(echo, 0, 50)
        gated_user = await run_frames(echo + loud_user, 50, 70)
        return gated_echo, gated_user

    gated_echo, gated_user = asyncio.run(go())
    assert ec._level_erl is not None and gated_echo >= 35
    assert gated_user == 0


def test_level_and_corr_gate_compose():
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection
    rng = np.random.default_rng(13)
    ref = PlaybackRef(clock=lambda: 0.0)
    x = rng.normal(0, 4000, 32000)
    ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
    d = 960
    echo = np.concatenate([np.zeros(d), x[:-d]]) * 0.25
    ec = EchoCancelIn(ref, res_rho=0.6, level_k=4.0, level_tau_ms=200.0, res_gain=0.0)
    async def push(f, dd): pass
    ec.push_frame = push
    async def go():
        for n in range(50):
            f = InputAudioRawFrame(
                audio=np.clip(echo[n * 320:(n + 1) * 320], -32768, 32767).astype(np.int16).tobytes(),
                sample_rate=16000, num_channels=1,
            )
            f.metadata["capture_end_t"] = (n + 1) * 0.02
            await EchoCancelIn.process_frame(ec, f, FrameDirection.DOWNSTREAM)
    asyncio.run(go())
    assert ec.corr_gated >= 20 and ec.level_gated >= 35


def test_level_gate_erl_median_resists_doubletalk_and_decays_fast():
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection
    rng = np.random.default_rng(17)
    ref = PlaybackRef(clock=lambda: 0.0)
    # 1.0 s of speech-like reference followed by 0.4 s of silence
    x = np.concatenate([rng.normal(0, 4000, 16000), np.zeros(6400)])
    ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
    d = 960
    echo = np.concatenate([np.zeros(d), x[:-d]]) * 0.25  # true G^2 = 0.0625
    # Inject a brief double-talk burst during playback, then moderate user speech 160 ms after playback stops
    mic = echo.copy()
    mic[30 * 320:35 * 320] += rng.normal(0, 1800, 5 * 320)
    mic[58 * 320:68 * 320] += rng.normal(0, 1500, 10 * 320)
    ec = EchoCancelIn(ref, level_k=4.0, level_tau_ms=60.0, level_lag_ms=60.0, res_gain=0.1)
    async def push(f, dd): pass
    ec.push_frame = push

    async def go():
        post_gated = 0
        for n in range(68):
            before = ec.level_gated
            f = InputAudioRawFrame(
                audio=np.clip(mic[n * 320:(n + 1) * 320], -32768, 32767).astype(np.int16).tobytes(),
                sample_rate=16000, num_channels=1,
            )
            f.metadata["capture_end_t"] = (n + 1) * 0.02
            await EchoCancelIn.process_frame(ec, f, FrameDirection.DOWNSTREAM)
            if n >= 58 and ec.level_gated > before:
                post_gated += 1
        return post_gated

    post_gated = asyncio.run(go())
    assert ec._level_erl is not None and 0.03 <= ec._level_erl <= 0.10, f"ERL drifted: {ec._level_erl}"
    assert post_gated == 0, f"reverb envelope held too long after playback: {post_gated} frames gated"


def test_echo_cancel_mdf_backend_cancels_reverb_echo():
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection
    rng = np.random.default_rng(31)
    ref = PlaybackRef(clock=lambda: 0.0)
    x = rng.normal(0, 4000, 16000 * 2)
    ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
    d = 960
    echo = np.concatenate([np.zeros(d), x[:-d]]) * 0.25
    ec = EchoCancelIn(ref, taps_ms=480, backend="mdf", postfilter=0.5)
    out_frames = []
    async def push(f, dd): out_frames.append(f)
    ec.push_frame = push

    async def go():
        for n in range(100):
            f = InputAudioRawFrame(
                audio=np.clip(echo[n * 320:(n + 1) * 320], -32768, 32767).astype(np.int16).tobytes(),
                sample_rate=16000, num_channels=1,
            )
            f.metadata["capture_end_t"] = (n + 1) * 0.02
            await EchoCancelIn.process_frame(ec, f, FrameDirection.DOWNSTREAM)

    asyncio.run(go())
    res = np.concatenate([np.frombuffer(f.audio, dtype=np.int16).astype(np.float64) for f in out_frames[50:]])
    orig = echo[50 * 320:100 * 320]
    erle = 10 * np.log10((np.mean(orig ** 2) + 1e-9) / (np.mean(res ** 2) + 1e-9))
    assert ec.backend == "mdf" and ec.guard.copies > 0 and erle > 12.0


def test_cold_start_level_gate_releases_once_mdf_converges():
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection
    rng = np.random.default_rng(41)
    ref = PlaybackRef(clock=lambda: 0.0)
    x = rng.normal(0, 4000, 16000 * 3)
    ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
    d = 960
    n_ir = int(16000 * 0.3)
    t = np.arange(n_ir) / 16000.0
    tail = np.random.default_rng(77).normal(0, 1, n_ir) * 10 ** (-3 * t / 0.3)
    tail[0] = 0.0
    tail *= 0.7 / np.sqrt((tail ** 2).sum())
    tail[0] = 0.7
    ir = tail / np.sqrt((tail ** 2).sum())
    echo = 0.25 * np.convolve(np.concatenate([np.zeros(d), x[:-d]]), ir)[:len(x)]
    # Moderate user speech after 1.6 s (well after MDF has converged)
    user = np.zeros_like(echo)
    user[80 * 320:110 * 320] = rng.normal(0, 1200, 30 * 320)
    mic = echo + user

    ec = EchoCancelIn(
        ref, taps_ms=480, backend="mdf", postfilter=1.0,
        level_k=4.0, level_tau_ms=60.0, level_lag_ms=60.0, res_gain=0.0,
        level_cold_erle_db=6.0, level_cold_frames=3,
    )
    async def push(f, dd): pass
    ec.push_frame = push

    async def go():
        gated_early = 0
        gated_dt = 0
        for n in range(110):
            before = ec.level_gated
            f = InputAudioRawFrame(
                audio=np.clip(mic[n * 320:(n + 1) * 320], -32768, 32767).astype(np.int16).tobytes(),
                sample_rate=16000, num_channels=1,
            )
            f.metadata["capture_end_t"] = (n + 1) * 0.02
            await EchoCancelIn.process_frame(ec, f, FrameDirection.DOWNSTREAM)
            if n < 30 and ec.level_gated > before:
                gated_early += 1
            if n >= 80 and ec.level_gated > before:
                gated_dt += 1
        return gated_early, gated_dt

    gated_early, gated_dt = asyncio.run(go())
    assert gated_early > 0, "cold-start gate should suppress early unconverged echo"
    assert ec._aec_converged, "MDF should converge and unlock the cold-start gate"
    assert ec.level_unlocked_frames > 0, "gate should release frames after convergence"
    assert gated_dt == 0, f"converged double-talk should not be level-gated: {gated_dt}"


def test_level_cold_total_db_holds_gate_on_loud_coupling():
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def drive(gain: float):
        rng = np.random.default_rng(29)
        ref = PlaybackRef(clock=lambda: 0.0)
        x = rng.normal(0, 4000, 16000)
        ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
        d = 960
        echo = np.concatenate([np.zeros(d), x[:-d]]) * gain
        ec = EchoCancelIn(
            ref, backend="mdf", taps_ms=120, level_k=4.0, level_tau_ms=60.0, level_lag_ms=60.0,
            level_cold_erle_db=8.0, level_cold_frames=2, level_cold_total_db=20.0,
            level_erl_cap=0.5, level_erl_peak_ratio=0.75, res_gain=0.05,
        )
        # Force guard to report exactly 9 dB ERLE (residual_ratio=0.125):
        # passes 8 dB ERLE alone, passes 20 dB total at -12 dB (0.125*0.063=0.008<=0.01),
        # but fails 20 dB total at -6 dB (0.125*0.25=0.031>0.01).
        ec.guard.copies = 1
        ec.guard.residual_ratio = lambda: 0.125
        ec.guard.process = lambda mic, r: mic.astype(np.float64) * np.sqrt(0.125)
        async def push(f, dd): pass
        ec.push_frame = push
        for n in range(15):
            f = InputAudioRawFrame(
                audio=np.clip(echo[n * 320:(n + 1) * 320], -32768, 32767).astype(np.int16).tobytes(),
                sample_rate=16000, num_channels=1,
            )
            f.metadata["capture_end_t"] = (n + 1) * 0.02
            await EchoCancelIn.process_frame(ec, f, FrameDirection.DOWNSTREAM)
        return ec

    ec_m12 = asyncio.run(drive(0.25))   # -12 dB
    ec_m6 = asyncio.run(drive(0.50))    # -6 dB
    assert ec_m12._level_erl is not None and ec_m12._aec_converged is True
    assert ec_m6._level_erl is not None and ec_m6._level_erl > 0.20 and ec_m6._aec_converged is False


def test_res_gain_erl_ref_scales_down_on_loud_coupling():
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def run_case(gain: float):
        rng = np.random.default_rng(31)
        ref = PlaybackRef(clock=lambda: 0.0)
        x = rng.normal(0, 4000, 16000)
        ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
        d = 960
        echo = np.concatenate([np.zeros(d), x[:-d]]) * gain
        ec = EchoCancelIn(
            ref, backend="mdf", taps_ms=120, level_k=4.0, level_tau_ms=60.0, level_lag_ms=60.0,
            res_gain=0.05, res_gain_erl_ref=0.063, level_erl_cap=0.5, level_erl_peak_ratio=0.75,
        )
        ec.guard.process = lambda mic, r: mic.astype(np.float64)
        out_rms = []
        async def push(f, dd):
            if isinstance(f, InputAudioRawFrame):
                arr = np.frombuffer(f.audio, dtype=np.int16).astype(np.float64)
                out_rms.append(float(np.sqrt(np.mean(arr ** 2))))
        ec.push_frame = push
        for n in range(20):
            f = InputAudioRawFrame(
                audio=np.clip(echo[n * 320:(n + 1) * 320], -32768, 32767).astype(np.int16).tobytes(),
                sample_rate=16000, num_channels=1,
            )
            f.metadata["capture_end_t"] = (n + 1) * 0.02
            await EchoCancelIn.process_frame(ec, f, FrameDirection.DOWNSTREAM)
        return ec, float(np.median(out_rms[-8:]))

    ec_m12, rms_m12 = asyncio.run(run_case(0.25))
    ec_m6, rms_m6 = asyncio.run(run_case(0.50))
    assert ec_m12.level_gated >= 10 and ec_m6.level_gated >= 10
    # Loud -6 dB coupling is 2x louder in input, yet ERL-scaled soft-mute keeps output RMS <= -12 dB output RMS
    assert rms_m6 <= rms_m12 * 1.15

def test_level_gate_double_talk_does_not_poison_erl():
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    rng = np.random.default_rng(52)
    ref = PlaybackRef(clock=lambda: 0.0)
    x = rng.normal(0, 8000, 16000)
    ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
    d = 960
    # True -12 dB echo (power ratio ~0.0625)
    echo = np.concatenate([np.zeros(d), x[:-d]]) * 0.25
    # Sustained double-talk (frames 12..30) whose peaks stay below 0.75 * max(|ref|)
    user = np.zeros_like(echo)
    user[12 * 320:30 * 320] = np.clip(rng.normal(0, 5000, 18 * 320), -12000, 12000)
    mic = echo + user

    ec = EchoCancelIn(
        ref, backend="mdf", taps_ms=120, level_k=4.0, level_tau_ms=60.0, level_lag_ms=60.0,
        res_gain=0.05, level_erl_cap=0.5, level_erl_peak_ratio=0.75,
    )
    ec.guard.process = lambda m, r: m.astype(np.float64)
    async def push(f, dd): pass
    ec.push_frame = push

    async def go():
        erl_max = 0.0
        for n in range(35):
            f = InputAudioRawFrame(
                audio=np.clip(mic[n * 320:(n + 1) * 320], -32768, 32767).astype(np.int16).tobytes(),
                sample_rate=16000, num_channels=1,
            )
            f.metadata["capture_end_t"] = (n + 1) * 0.02
            await EchoCancelIn.process_frame(ec, f, FrameDirection.DOWNSTREAM)
            if ec._level_erl is not None:
                erl_max = max(erl_max, ec._level_erl)
        return erl_max

    erl_max = asyncio.run(go())
    assert ec._level_erl is not None
    # Without the 2x double-talk ERL guard, sustained double-talk poisoned _level_erl to 0.50 (level_erl_cap)
    assert erl_max < 0.15, f"double-talk poisoned ERL up to {erl_max}"


def test_level_gate_max_ratio_caps_loud_coupling_threshold():
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def run_with_cap(max_ratio):
        rng = np.random.default_rng(61)
        ref = PlaybackRef(clock=lambda: 0.0)
        x = rng.normal(0, 6000, 16000)
        ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
        d = 960
        # Loud -6 dB coupling (power ratio ~0.25): level_k=4.0 * 0.25 = 1.00 * env without cap
        echo = np.concatenate([np.zeros(d), x[:-d]]) * 0.50
        # Equal-level user speech during frames 20..35 (power ~0.85x ref, total mic ~1.1x ref)
        user = np.zeros_like(echo)
        user[20 * 320:35 * 320] = rng.normal(0, 5200, 15 * 320)
        mic = echo + user

        ec = EchoCancelIn(
            ref, backend="mdf", taps_ms=120, level_k=4.0, level_tau_ms=60.0, level_lag_ms=60.0,
            res_gain=0.05, level_erl_cap=0.5, level_erl_peak_ratio=0.75,
            level_max_ratio=max_ratio,
        )
        ec.guard.process = lambda m, r: m.astype(np.float64)
        async def push(f, dd): pass
        ec.push_frame = push

        echo_gated = 0
        dt_gated = 0
        for n in range(35):
            before = ec.level_gated
            f = InputAudioRawFrame(
                audio=np.clip(mic[n * 320:(n + 1) * 320], -32768, 32767).astype(np.int16).tobytes(),
                sample_rate=16000, num_channels=1,
            )
            f.metadata["capture_end_t"] = (n + 1) * 0.02
            await EchoCancelIn.process_frame(ec, f, FrameDirection.DOWNSTREAM)
            delta = ec.level_gated - before
            if 5 <= n < 20:
                echo_gated += delta
            elif n >= 20:
                dt_gated += delta
        return echo_gated, dt_gated, ec._level_erl

    echo_uncapped, dt_uncapped, _ = asyncio.run(run_with_cap(None))
    echo_capped, dt_capped, erl_capped = asyncio.run(run_with_cap(0.65))
    assert erl_capped is not None and 0.15 < erl_capped < 0.35
    # Pure -6 dB echo stays gated with cap=0.65, while double-talk frames stop getting soft-muted
    assert echo_capped >= 12
    assert dt_uncapped >= 5 and dt_capped < dt_uncapped


def test_fg_reset_dt_guard_blocks_doubletalk_reset():
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection
    rng = np.random.default_rng(52)
    ref = PlaybackRef(clock=lambda: 0.0)
    x = rng.normal(0, 3000, 16000)
    ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
    ec = EchoCancelIn(
        ref, taps_ms=200, backend="mdf", level_k=4.0,
        fg_reset_dt_guard=True, fg_reset_ratio=1.1, fg_reset_frames=1,
    )
    ec.guard.adapt = False
    ec.guard.W[:] = 2.0
    ec.guard.Wf[:] = 2.0
    ec._level_erl = 0.06
    ec._level_env = float((x[:320] ** 2).sum())
    ec.push_frame = lambda f, d: asyncio.sleep(0)

    async def go():
        # Loud near-end speech (double-talk): m_e >> 2 * erl * level_env -> reset blocked
        loud_mic = rng.normal(0, 4000, 320)
        f = InputAudioRawFrame(
            audio=np.clip(loud_mic, -32768, 32767).astype(np.int16).tobytes(),
            sample_rate=16000, num_channels=1,
        )
        f.metadata["capture_end_t"] = 0.02
        await EchoCancelIn.process_frame(ec, f, FrameDirection.DOWNSTREAM)

    asyncio.run(go())
    assert ec.fg_reset_dt_blocked == 1
    assert ec.guard.resets == 0


def test_postfilter_dt_scale_preserves_doubletalk_speech():
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def run(dt_scale):
        rng = np.random.default_rng(43)
        ref = PlaybackRef(clock=lambda: 0.0)
        x = rng.normal(0, 4000, 16000 * 2)
        ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
        d = 960
        echo = np.concatenate([np.zeros(d), x[:-d]]) * 0.5
        user = np.zeros_like(echo)
        user[50 * 320:80 * 320] = rng.normal(0, 3500, 30 * 320)
        mic = echo + user
        ec = EchoCancelIn(
            ref, taps_ms=200, backend="mdf", postfilter=1.5,
            level_k=4.0, level_tau_ms=60.0, level_lag_ms=60.0,
            level_erl_cap=0.5, level_erl_peak_ratio=0.75,
            fg_reset_dt_guard=True, fg_reset_ratio=1.5, fg_reset_frames=3,
            postfilter_dt_scale=dt_scale,
        )
        outs = []
        async def push(f, dd): outs.append(np.frombuffer(f.audio, dtype=np.int16).astype(np.float64))
        ec.push_frame = push
        for n in range(80):
            f = InputAudioRawFrame(
                audio=np.clip(mic[n * 320:(n + 1) * 320], -32768, 32767).astype(np.int16).tobytes(),
                sample_rate=16000, num_channels=1,
            )
            f.metadata["capture_end_t"] = (n + 1) * 0.02
            await EchoCancelIn.process_frame(ec, f, FrameDirection.DOWNSTREAM)
        dt_rms = float(np.sqrt(np.mean(np.concatenate(outs[50:80]) ** 2)))
        return ec, dt_rms

    ec_base, rms_base = asyncio.run(run(None))
    ec_scaled, rms_scaled = asyncio.run(run(0.0))
    assert ec_base.postfilter_dt_scaled == 0
    assert ec_scaled.postfilter_dt_scaled > 0
    assert rms_scaled > rms_base * 1.1


def test_level_soft_knee_preserves_doubletalk_and_suppresses_echo():
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def run_case(soft_knee: bool):
        rng = np.random.default_rng(96)
        ref = PlaybackRef(clock=lambda: 0.0)
        x = rng.normal(0, 4000, 16000)
        ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
        d = 960
        # -6 dB echo (gain=0.5, ERL ~ 0.25)
        echo = np.concatenate([np.zeros(d), x[:-d]]) * 0.5
        # Frames 10..11: 1.5x energy echo peaks (between 1.0*erl and 2.0*erl) must stay pinned at res_gain
        # Frames 12..19: add user speech so mic energy sits between lo (2.0*erl*env ~ 0.50*env) and hi (0.75*env)
        mic = echo.copy()
        mic[10 * 320:12 * 320] *= np.sqrt(1.5)
        mic[12 * 320:20 * 320] += rng.normal(0, 2600, 8 * 320)
        ec = EchoCancelIn(
            ref, backend="mdf", taps_ms=120, level_k=4.0, level_tau_ms=60.0, level_lag_ms=60.0,
            res_gain=0.05, level_erl_cap=0.5, level_erl_peak_ratio=0.75, level_max_ratio=0.75,
            level_soft_knee=soft_knee,
        )
        ec.guard.process = lambda m, r: m.astype(np.float64)
        rms_echo, rms_dt = [], []
        async def push(f, dd):
            if isinstance(f, InputAudioRawFrame):
                arr = np.frombuffer(f.audio, dtype=np.int16).astype(np.float64)
                val = float(np.sqrt(np.mean(arr ** 2)))
                if len(rms_echo) < 12:
                    rms_echo.append(val)
                else:
                    rms_dt.append(val)
        ec.push_frame = push
        for n in range(20):
            f = InputAudioRawFrame(
                audio=np.clip(mic[n * 320:(n + 1) * 320], -32768, 32767).astype(np.int16).tobytes(),
                sample_rate=16000, num_channels=1,
            )
            f.metadata["capture_end_t"] = (n + 1) * 0.02
            await EchoCancelIn.process_frame(ec, f, FrameDirection.DOWNSTREAM)
        return ec, float(np.median(rms_echo[6:])), float(np.median(rms_dt))

    ec_hard, echo_hard, dt_hard = asyncio.run(run_case(False))
    ec_soft, echo_soft, dt_soft = asyncio.run(run_case(True))
    # Pure echo and 1.5x echo peaks stay pinned at res_gain (floor = 2.0 * erl)
    assert echo_soft <= echo_hard * 1.05
    # Double-talk between erl*env and eff_ratio*env is preserved significantly better with soft knee
    assert ec_hard.level_soft_frames == 0
    assert ec_soft.level_soft_frames > 0
    assert dt_soft > dt_hard * 2.5, f"expected soft knee to lift double-talk ({dt_soft:.1f} vs {dt_hard:.1f})"


def test_postfilter_erl_ref_boosts_only_loud_coupling():
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def run_case(echo_gain: float, erl_ref: float | None):
        rng = np.random.default_rng(99)
        ref = PlaybackRef(clock=lambda: 0.0)
        x = rng.normal(0, 4000, 16000)
        ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
        d = 960
        echo = np.concatenate([np.zeros(d), x[:-d]]) * echo_gain
        ec = EchoCancelIn(
            ref, backend="mdf", taps_ms=120, level_k=4.0, level_tau_ms=60.0, level_lag_ms=60.0,
            res_gain=1.0, level_erl_cap=0.5, level_erl_peak_ratio=0.75,
            postfilter=1.0, postfilter_erl_ref=erl_ref, postfilter_erl_max_scale=1.5,
        )
        out_rms = []
        async def push(f, dd):
            if isinstance(f, InputAudioRawFrame):
                arr = np.frombuffer(f.audio, dtype=np.int16).astype(np.float64)
                out_rms.append(float(np.sqrt(np.mean(arr ** 2))))
        ec.push_frame = push
        for n in range(30):
            f = InputAudioRawFrame(
                audio=np.clip(echo[n * 320:(n + 1) * 320], -32768, 32767).astype(np.int16).tobytes(),
                sample_rate=16000, num_channels=1,
            )
            f.metadata["capture_end_t"] = (n + 1) * 0.02
            await EchoCancelIn.process_frame(ec, f, FrameDirection.DOWNSTREAM)
        return ec, float(np.median(out_rms[15:]))

    # -12 dB coupling (gain=0.25, ERL ~ 0.0625 <= 0.12): no boost, identical residual
    ec_q_base, rms_q_base = asyncio.run(run_case(0.25, None))
    ec_q_erl, rms_q_erl = asyncio.run(run_case(0.25, 0.12))
    assert ec_q_erl.postfilter_erl_boosted == 0
    assert abs(rms_q_erl - rms_q_base) < 1e-3

    # -6 dB coupling (gain=0.50, ERL ~ 0.25 > 0.12): boosts postfilter and lowers residual
    ec_l_base, rms_l_base = asyncio.run(run_case(0.50, None))
    ec_l_erl, rms_l_erl = asyncio.run(run_case(0.50, 0.12))
    assert ec_l_base.postfilter_erl_boosted == 0
    assert ec_l_erl.postfilter_erl_boosted > 0
    assert rms_l_erl <= rms_l_base

def test_level_soft_knee_release_bridges_dip_without_opening_on_echo():
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def drive(release: float):
        rng = np.random.default_rng(71)
        ref = PlaybackRef(clock=lambda: 0.0)
        n_frames = 45
        x = rng.normal(0, 4000, n_frames * 320)
        ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
        d = 960
        echo = np.concatenate([np.zeros(d), x[:-d]]) * 0.25  # -12 dB
        user = np.zeros_like(echo)
        # Double-talk burst frames 15..22, 2-frame inter-syllable dip frames 23..24, burst 25..28, then echo only
        user[15 * 320:23 * 320] = rng.normal(0, 3200, 8 * 320)
        user[25 * 320:29 * 320] = rng.normal(0, 3200, 4 * 320)
        mic = echo + user

        ec = EchoCancelIn(
            ref, backend="mdf", taps_ms=120, level_k=4.0, level_tau_ms=60.0, level_lag_ms=60.0,
            res_gain=0.05, level_erl_cap=0.5, level_erl_peak_ratio=0.75, level_max_ratio=0.75,
            level_soft_knee=True, level_soft_knee_floor=2.0, level_soft_knee_release=release,
        )
        ec.guard.process = lambda m, r: m.astype(np.float64)
        rms_out = []
        async def push(f, dd):
            if isinstance(f, InputAudioRawFrame):
                arr = np.frombuffer(f.audio, dtype=np.int16).astype(np.float64)
                rms_out.append(float(np.sqrt(np.mean(arr * arr))))
        ec.push_frame = push
        for n in range(n_frames):
            f = InputAudioRawFrame(
                audio=np.clip(mic[n * 320:(n + 1) * 320], -32768, 32767).astype(np.int16).tobytes(),
                sample_rate=16000, num_channels=1,
            )
            f.metadata["capture_end_t"] = (n + 1) * 0.02
            await EchoCancelIn.process_frame(ec, f, FrameDirection.DOWNSTREAM)
        return rms_out, ec

    rms0, ec0 = asyncio.run(drive(0.0))
    rms7, ec7 = asyncio.run(drive(0.7))
    # Pure echo before speech (frames 6..14): identical suppression, release does not open on echo
    assert np.mean(rms7[6:15]) <= np.mean(rms0[6:15]) * 1.05
    # 2-frame dip (frames 23..24): release bridges the dip with significantly higher gain than instant drop
    assert ec7.level_soft_release_frames >= 2
    assert np.mean(rms7[23:25]) > np.mean(rms0[23:25]) * 3.0
    # After speech ends (frames 40..44): decayed back to res_gain
    assert np.mean(rms7[40:45]) <= np.mean(rms0[40:45]) * 1.05


def test_level_soft_knee_erl_ref_tightens_floor_at_high_erl():
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def run(erl_ref, erl_val):
        rng = np.random.default_rng(77)
        ref = PlaybackRef(clock=lambda: 0.0)
        x = rng.normal(0, 4000, 16000)
        ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
        ec = EchoCancelIn(
            ref, taps_ms=200, backend="mdf", level_k=4.0, res_gain=0.05,
            level_max_ratio=0.75, level_soft_knee=True, level_soft_knee_floor=2.0,
            level_soft_knee_erl_ref=erl_ref,
        )
        ec.guard.adapt = False
        outs = []
        async def push(f, d): outs.append(np.frombuffer(f.audio, dtype=np.int16).astype(np.float64))
        ec.push_frame = push
        # Warm up _level_tail on delayed ref frames (t_cap >= 0.08 s)
        for n in range(4, 15):
            t_cap = (n + 1) * 0.02
            ec._level_erl = erl_val
            ec._erl_hist.clear()
            ec._erl_hist.extend([erl_val] * 5)
            r_seg = ref.read(t_cap - 0.06, 320)
            r_e = float(r_seg @ r_seg)
            dec = float(np.exp(-20.0 / 60.0))
            next_env = 0.5 * r_e + 0.5 * (ec._level_tail * dec + (1.0 - dec) * r_e)
            # 2.5x erl * env: above base floor 2.0, below tightened floor 2.0 * sqrt(0.24 / 0.12) = 2.83
            target_e = 2.5 * erl_val * next_env
            v = rng.normal(0, 1.0, 320)
            v = v * np.sqrt(target_e / float(v @ v))
            f = InputAudioRawFrame(
                audio=np.clip(v, -32768, 32767).astype(np.int16).tobytes(),
                sample_rate=16000, num_channels=1,
            )
            f.metadata["capture_end_t"] = t_cap
            await EchoCancelIn.process_frame(ec, f, FrameDirection.DOWNSTREAM)
        return ec, float(np.sqrt(np.mean(outs[-1] ** 2)))

    ec_base, rms_base = asyncio.run(run(None, 0.24))
    ec_tight, rms_tight = asyncio.run(run(0.12, 0.24))
    ec_low, rms_low = asyncio.run(run(0.12, 0.05))
    assert ec_base.level_soft_erl_tightened == 0
    assert ec_tight.level_soft_erl_tightened > 0
    # At high ERL (0.24 > 0.12), tightened floor keeps the 2.5x peak pinned at res_gain (0.05)
    assert rms_tight < rms_base * 0.5
    # At low ERL (0.05 <= 0.12), erl_ref does not tighten
    assert ec_low.level_soft_erl_tightened == 0

def test_copy_ratio_and_copy_erle_passthrough():
    """Opt-in copy_ratio/copy_erle wire cleanly into MdfEchoGuard and preserve no-echo protection."""
    from echo_cancel import EchoCancelIn, PlaybackRef
    import numpy as np
    ref = PlaybackRef(clock=lambda: 0.0)
    ec_def = EchoCancelIn(ref, taps_ms=200, backend="mdf")
    ec_loose = EchoCancelIn(ref, taps_ms=200, backend="mdf", copy_ratio=0.92, copy_erle=0.70)
    assert ec_def.guard.copy_ratio == 0.85 and ec_def.guard.copy_erle == 0.5
    assert ec_loose.guard.copy_ratio == 0.92 and ec_loose.guard.copy_erle == 0.70
    # Pure user speech with uncorrelated ref must still not copy or leak
    rng = np.random.default_rng(91)
    r = rng.standard_normal(16000) * 3000.0
    u = rng.standard_normal(16000) * 3000.0
    out = np.concatenate([ec_loose.guard.process(u[i:i + 320], r[i:i + 320]) for i in range(0, 16000, 320)])
    assert np.allclose(out, u)
    assert ec_loose.guard.copies == 0


def test_copy_dt_guard_blocks_fg_copy_during_double_talk():
    """Opt-in copy_dt_guard blocks Wf=W foreground copies while dt_active is true."""
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    rng = np.random.default_rng(92)
    ref = PlaybackRef(clock=lambda: 0.0)
    x = rng.normal(0, 6000, 16000)
    ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
    d = 960
    echo = np.concatenate([np.zeros(d), x[:-d]]) * 0.30
    user = np.zeros_like(echo)
    user[25 * 320:40 * 320] = rng.normal(0, 7000, 15 * 320)
    mic = echo + user

    async def run_case(guard_on: bool):
        ec = EchoCancelIn(
            ref, backend="mdf", taps_ms=120, level_k=4.0, level_tau_ms=60.0, level_lag_ms=60.0,
            res_gain=0.05, level_erl_cap=0.5, level_erl_peak_ratio=0.75,
            copy_ratio=0.92, copy_erle=0.70, copy_dt_guard=guard_on,
        )
        async def push(f, dd): pass
        ec.push_frame = push
        copies_before_dt = 0
        copies_after_dt = 0
        for n in range(42):
            f = InputAudioRawFrame(
                audio=np.clip(mic[n * 320:(n + 1) * 320], -32768, 32767).astype(np.int16).tobytes(),
                sample_rate=16000, num_channels=1,
            )
            f.metadata["capture_end_t"] = (n + 1) * 0.02
            await EchoCancelIn.process_frame(ec, f, FrameDirection.DOWNSTREAM)
            if n == 24:
                copies_before_dt = ec.guard.copies
            if n == 39:
                copies_after_dt = ec.guard.copies
        return ec, copies_before_dt, copies_after_dt

    ec_off, b_off, a_off = asyncio.run(run_case(False))
    ec_on, b_on, a_on = asyncio.run(run_case(True))
    assert ec_off.fg_copy_dt_blocked == 0
    assert ec_on.fg_copy_dt_blocked >= 8
    # Echo-only adaptation before double-talk still copies normally
    assert b_on > 0 and b_on == b_off
    # During double-talk, guarded mode makes no more copies than unguarded
    assert (a_on - b_on) <= (a_off - b_off)


def test_copy_dt_k_raises_copy_guard_threshold():
    """Opt-in copy_dt_k raises the double-talk ratio required to block Wf=W copies."""
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    rng = np.random.default_rng(93)
    ref = PlaybackRef(clock=lambda: 0.0)
    x = rng.normal(0, 6000, 16000)
    ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
    d = 960
    echo = np.concatenate([np.zeros(d), x[:-d]]) * 0.30
    # Moderate echo transient (~2.5-3.5x learned ERL) vs strong double-talk (>4x)
    transient = np.zeros_like(echo)
    transient[25 * 320:35 * 320] = echo[25 * 320:35 * 320] * 0.75
    strong_dt = np.zeros_like(echo)
    strong_dt[35 * 320:42 * 320] = rng.normal(0, 9000, 7 * 320)
    mic = echo + transient + strong_dt

    async def run_case(copy_dt_k: float | None):
        ec = EchoCancelIn(
            ref, backend="mdf", taps_ms=120, level_k=4.0, level_tau_ms=60.0, level_lag_ms=60.0,
            res_gain=0.05, level_erl_cap=0.5, level_erl_peak_ratio=0.75,
            copy_ratio=0.92, copy_erle=0.70, copy_dt_guard=True, copy_dt_k=copy_dt_k,
        )
        async def push(f, dd): pass
        ec.push_frame = push
        blocked_transient = 0
        blocked_strong = 0
        for n in range(42):
            f = InputAudioRawFrame(
                audio=np.clip(mic[n * 320:(n + 1) * 320], -32768, 32767).astype(np.int16).tobytes(),
                sample_rate=16000, num_channels=1,
            )
            f.metadata["capture_end_t"] = (n + 1) * 0.02
            before = ec.fg_copy_dt_blocked
            await EchoCancelIn.process_frame(ec, f, FrameDirection.DOWNSTREAM)
            if 25 <= n < 35 and ec.fg_copy_dt_blocked > before:
                blocked_transient += 1
            if 35 <= n < 42 and ec.fg_copy_dt_blocked > before:
                blocked_strong += 1
        return ec, blocked_transient, blocked_strong

    ec_def, tr_def, st_def = asyncio.run(run_case(None))
    ec_hi, tr_hi, st_hi = asyncio.run(run_case(4.0))
    assert ec_def.copy_dt_k is None and ec_hi.copy_dt_k == 4.0
    # Higher copy_dt_k blocks strictly fewer moderate echo-transient frames
    assert tr_hi < tr_def
    # Strong double-talk (>4x ERL) is still blocked under copy_dt_k=4.0
    assert st_hi >= 5


def test_echo_mu_opt_in_wiring():
    """Opt-in mu passes through EchoCancelIn to MdfEchoGuard and NlmsEchoGuard without changing defaults."""
    ref = PlaybackRef(clock=lambda: 0.0)
    ec_mdf_def = EchoCancelIn(ref, backend="mdf")
    ec_nlms_def = EchoCancelIn(ref, backend="nlms")
    ec_mdf_10 = EchoCancelIn(ref, backend="mdf", mu=1.0)
    ec_mdf_20 = EchoCancelIn(ref, backend="mdf", mu=2.0)
    ec_nlms_08 = EchoCancelIn(ref, backend="nlms", mu=0.8)
    assert ec_mdf_def.guard.mu == 1.5
    assert ec_nlms_def.guard.mu == 0.5
    assert ec_mdf_10.guard.mu == 1.0
    assert ec_mdf_20.guard.mu == 2.0
    assert ec_nlms_08.guard.mu == 0.8
def test_echo_psd_beta_opt_in_wiring():
    """Opt-in psd_beta passes through EchoCancelIn to MdfEchoGuard without changing default 0.65."""
    ref = PlaybackRef(clock=lambda: 0.0)
    ec_def = EchoCancelIn(ref, backend="mdf")
    ec_85 = EchoCancelIn(ref, backend="mdf", psd_beta=0.85)
    assert ec_def.guard.psd_beta == 0.65
    assert ec_85.guard.psd_beta == 0.85

def test_echo_floor_rms_opt_in_wiring():
    """Opt-in floor_rms passes through EchoCancelIn to MdfEchoGuard and NlmsEchoGuard without changing defaults."""
    ref = PlaybackRef(clock=lambda: 0.0)
    ec_mdf_def = EchoCancelIn(ref, backend="mdf")
    ec_nlms_def = EchoCancelIn(ref, backend="nlms")
    ec_mdf_10 = EchoCancelIn(ref, backend="mdf", floor_rms=10.0)
    ec_mdf_100 = EchoCancelIn(ref, backend="mdf", floor_rms=100.0)
    ec_nlms_50 = EchoCancelIn(ref, backend="nlms", floor_rms=50.0)
    assert ec_mdf_def.guard.floor_rms == 30.0
    assert ec_nlms_def.guard.floor_rms == 100.0
    assert ec_mdf_10.guard.floor_rms == 10.0
    assert ec_mdf_10.guard.delta == ec_mdf_10.guard.N * (10.0 ** 2)
    assert ec_mdf_10.guard.ref_floor_e == ec_mdf_10.guard.B * (10.0 ** 2)
    assert ec_mdf_100.guard.floor_rms == 100.0
    assert ec_mdf_100.guard.delta == ec_mdf_100.guard.N * (100.0 ** 2)
    assert ec_nlms_50.guard.floor_rms == 50.0
    assert ec_nlms_50.guard.delta == ec_nlms_50.guard.L * (50.0 ** 2)


def test_level_soft_knee_max_ratio_prevents_high_erl_collapse():
    """Opt-in level_soft_knee_max_ratio caps _lo relative to _hi so ERL tightening never collapses
    the soft-knee ramp to zero width when level_max_ratio caps _hi (e.g. -6 dB louder echo)."""
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def run(max_ratio):
        rng = np.random.default_rng(132)
        ref = PlaybackRef(clock=lambda: 0.0)
        x = rng.normal(0, 5000, 16000)
        ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
        ec = EchoCancelIn(
            ref, taps_ms=200, backend="mdf", level_k=4.0, res_gain=0.05,
            level_max_ratio=0.75, level_soft_knee=True, level_soft_knee_floor=1.8,
            level_soft_knee_erl_ref=0.12, level_soft_knee_max_ratio=max_ratio,
        )
        ec.guard.adapt = False
        outs = []
        async def push(f, d): outs.append(np.frombuffer(f.audio, dtype=np.int16).astype(np.float64))
        ec.push_frame = push
        erl_val = 0.35
        for n in range(4, 14):
            t_cap = (n + 1) * 0.02
            ec._level_erl = erl_val
            ec._erl_hist.clear()
            ec._erl_hist.extend([erl_val] * 5)
            r_seg = ref.read(t_cap - 0.06, 320)
            r_e = float(r_seg @ r_seg)
            dec = float(np.exp(-20.0 / 60.0))
            next_env = 0.5 * r_e + 0.5 * (ec._level_tail * dec + (1.0 - dec) * r_e)
            # m_e = 0.68 * env: below _hi = 0.75 * env, above capped _lo = 0.65 * 0.75 * env = 0.4875 * env,
            # but below uncapped _lo = 1.8 * sqrt(0.35/0.12) * 0.35 * env = 1.076 * env (> _hi -> collapsed)
            m = rng.normal(0, 1, 320)
            m *= np.sqrt(0.68 * next_env / float(m @ m))
            fr = InputAudioRawFrame(audio=np.clip(m, -32768, 32767).astype(np.int16).tobytes(),
                                    sample_rate=16000, num_channels=1)
            fr.metadata["capture_end_t"] = t_cap
            await ec.process_frame(fr, FrameDirection.DOWNSTREAM)
        return ec, [float(np.sqrt(np.mean(o ** 2))) for o in outs]

    ec_collapsed, rms_collapsed = asyncio.run(run(None))
    ec_capped, rms_capped = asyncio.run(run(0.65))
    assert ec_collapsed.level_soft_knee_max_ratio is None
    assert ec_collapsed.level_soft_frames == 0
    assert ec_collapsed.level_soft_lo_capped == 0
    assert ec_capped.level_soft_knee_max_ratio == 0.65
    assert ec_capped.level_soft_lo_capped > 0
    assert ec_capped.level_soft_frames > 0
    assert np.mean(rms_capped) > np.mean(rms_collapsed) * 5.0


def test_dt_bypass_ratio_bypasses_unconverged_filter_during_double_talk():
    """Opt-in dt_bypass_ratio bypasses unconverged filter output during strong double-talk when
    residual energy >= dt_bypass_ratio * mic energy, without firing on echo-only or converged AEC."""
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def run(ratio, converged, is_dt):
        rng = np.random.default_rng(137)
        ref = PlaybackRef(clock=lambda: 0.0)
        x = rng.normal(0, 4000, 16000)
        ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
        ec = EchoCancelIn(
            ref, taps_ms=200, backend="mdf", level_k=4.0, res_gain=0.05,
            dt_bypass_ratio=ratio,
        )
        ec._level_erl = 0.20
        ec._level_env = float(320 * (4000.0 ** 2))
        ec._aec_converged = converged
        # Build mic frame: strong double-talk (m_e >> 2*erl*env) vs echo-only (m_e = 0.2*env)
        mic = rng.normal(0, 8000 if is_dt else 1700, 320)
        mic_i16 = np.clip(mic, -32768, 32767).astype(np.int16)
        mic_f = mic_i16.astype(np.float64)
        # Stub guard returns a distorted signal with 0.92x mic energy (below 1.0 clamp, above 0.85 bypass)
        distorted = rng.normal(0, 1, 320)
        distorted *= np.sqrt(0.92 * float(mic_f @ mic_f) / float(distorted @ distorted))
        ec.guard.process = lambda m, r, **kw: distorted.copy()
        outs = []
        async def push(f, d): outs.append(np.frombuffer(f.audio, dtype=np.int16).astype(np.float64))
        ec.push_frame = push
        fr = InputAudioRawFrame(audio=mic_i16.tobytes(), sample_rate=16000, num_channels=1)
        fr.metadata["capture_end_t"] = 0.12
        await ec.process_frame(fr, FrameDirection.DOWNSTREAM)
        return ec, outs[0], mic_f

    ec_off, out_off, mic_dt = asyncio.run(run(None, False, True))
    ec_on, out_on, mic_dt2 = asyncio.run(run(0.85, False, True))
    ec_conv, out_conv, _ = asyncio.run(run(0.85, True, True))
    ec_echo, _, _ = asyncio.run(run(0.85, False, False))

    assert ec_off.dt_bypassed == 0
    assert not np.allclose(out_off, mic_dt)
    assert ec_on.dt_bypassed == 1
    assert np.allclose(out_on, mic_dt2)
    assert ec_conv.dt_bypassed == 0
    assert not np.allclose(out_conv, mic_dt2)
    assert ec_echo.dt_bypassed == 0


def test_dt_bypass_ratio_skips_echo_transients_and_respects_min_erl():
    """dt_bypass_ratio must never fire on echo transients inside raw_level_hit (2*erl <= m_e/env < eff_ratio)
    and must respect opt-in dt_bypass_min_erl."""
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def run(erl: float, mic_std: float, min_erl: float | None):
        rng = np.random.default_rng(138)
        ref = PlaybackRef(clock=lambda: 0.0)
        x = rng.normal(0, 4000, 16000)
        ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
        ec = EchoCancelIn(
            ref, taps_ms=200, backend="mdf", level_k=4.0, res_gain=0.05,
            dt_bypass_ratio=0.70, dt_bypass_min_erl=min_erl,
        )
        ec._level_erl = erl
        ec._level_env = float(320 * (4000.0 ** 2))
        ec._level_tail = ec._level_env
        ec._aec_converged = False
        mic = rng.normal(0, mic_std, 320)
        mic_i16 = np.clip(mic, -32768, 32767).astype(np.int16)
        mic_f = mic_i16.astype(np.float64)
        distorted = rng.normal(0, 1, 320)
        distorted *= np.sqrt(0.85 * float(mic_f @ mic_f) / float(distorted @ distorted))
        ec.guard.process = lambda m, r, **kw: distorted.copy()
        async def push(f, d): pass
        ec.push_frame = push
        fr = InputAudioRawFrame(audio=mic_i16.tobytes(), sample_rate=16000, num_channels=1)
        fr.metadata["capture_end_t"] = 0.12
        await ec.process_frame(fr, FrameDirection.DOWNSTREAM)
        return ec

    # Low-ERL (-12 dB, erl=0.06) echo transient: m_e/env ~ 0.16 (between 2*erl=0.12 and 4*erl=0.24)
    # -> dt_active=True, raw_level_hit=True -> must NOT bypass!
    ec_transient = asyncio.run(run(erl=0.06, mic_std=1600.0, min_erl=None))
    assert ec_transient.dt_bypassed == 0
    assert ec_transient.level_gated == 1

    # Low-ERL strong double-talk (m_e/env >> 0.24) blocked by dt_bypass_min_erl=0.10, allowed when min_erl=None
    ec_low_blocked = asyncio.run(run(erl=0.06, mic_std=6000.0, min_erl=0.10))
    ec_low_allowed = asyncio.run(run(erl=0.06, mic_std=6000.0, min_erl=None))
    assert ec_low_blocked.dt_bypassed == 0
    assert ec_low_allowed.dt_bypassed == 1

    # High-ERL (-6 dB, erl=0.20) strong double-talk allowed with dt_bypass_min_erl=0.10
    ec_high_allowed = asyncio.run(run(erl=0.20, mic_std=8000.0, min_erl=0.10))
    assert ec_high_allowed.dt_bypassed == 1


def test_echo_cancel_stamps_vs_dt_rms_only_on_strong_double_talk():
    """Verify EchoCancelIn stamps vs_dt_rms on unmuted strong double-talk and omits it on echo-only."""
    import asyncio
    import numpy as np
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection
    from echo_cancel import EchoCancelIn, PlaybackRef

    async def _run():
        t = [0.0]
        ref = PlaybackRef(clock=lambda: t[0])
        ec = EchoCancelIn(ref, backend="mdf", level_k=4.0, res_rho=0.6, res_gain=0.0)
        pushed = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        ec.push_frame = _capture  # type: ignore[method-assign]
        rng = np.random.default_rng(151)
        # Feed 15 frames of pure echo (gain 0.25) so ERL and envelope calibrate
        for _ in range(15):
            spk = (rng.normal(0, 6000, 320)).astype(np.int16)
            t[0] += 0.02
            ref.write(spk.tobytes(), 16000, now=t[0])
            mic = (spk.astype(np.float64) * 0.25).astype(np.int16)
            await ec.process_frame(
                InputAudioRawFrame(audio=mic.tobytes(), sample_rate=16000, num_channels=1),
                FrameDirection.DOWNSTREAM,
            )
        # Echo-only tail frames should NOT carry vs_dt_rms
        assert all("vs_dt_rms" not in (fr.metadata or {}) for fr in pushed[-5:])

        # Now inject strong near-end speech (RMS ~8000) on top of playback echo
        spk = (rng.normal(0, 6000, 320)).astype(np.int16)
        t[0] += 0.02
        ref.write(spk.tobytes(), 16000, now=t[0])
        user = (rng.normal(0, 8000, 320)).astype(np.int16)
        mic = np.clip(spk.astype(np.float64) * 0.25 + user.astype(np.float64), -32768, 32767).astype(np.int16)
        await ec.process_frame(
            InputAudioRawFrame(audio=mic.tobytes(), sample_rate=16000, num_channels=1),
            FrameDirection.DOWNSTREAM,
        )
        last_md = pushed[-1].metadata or {}
        assert "vs_dt_rms" in last_md and last_md["vs_dt_rms"] >= 3500.0

    asyncio.run(_run())
def test_high_rtt_lag_lock_prevents_pre_arrival_erl_poisoning():
    """High-RTT (220 ms) echo must not poison _level_erl during pre-arrival silence/tail noise."""
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    rng = np.random.default_rng(152)
    ref = PlaybackRef(clock=lambda: 0.0)
    # 1.6 s of far-end playback audio
    x = rng.normal(0, 5000, 16000 * 2).astype(np.float64)
    ref.write(np.clip(x, -32768, 32767).astype(np.int16).tobytes(), 16000, now=0.0)

    # Simulate 220 ms (3520 samples) 3G RTT delay: first 11 frames (220 ms) have silence + tiny tail noise
    delay_samples = int(0.220 * 16000)
    echo = np.concatenate([np.zeros(delay_samples), x[:-delay_samples]]) * 0.25
    # Inject small uncorrelated residual noise (RMS ~180) on frames 4..8 before echo arrives
    echo[4 * 320:9 * 320] = rng.normal(0, 180, 5 * 320)

    ec = EchoCancelIn(
        ref, backend="mdf", taps_ms=480, maxlag_ms=360,
        res_rho=0.6, res_gain=0.0, level_k=4.0, level_lag_ms=60.0, level_tau_ms=60.0,
    )
    async def _noop(f, d):
        pass
    ec.push_frame = _noop  # type: ignore[method-assign]

    async def _run():
        for i in range(60):  # 1.2 s total
            f = InputAudioRawFrame(
                audio=np.clip(echo[i * 320:(i + 1) * 320], -32768, 32767).astype(np.int16).tobytes(),
                sample_rate=16000, num_channels=1,
            )
            f.metadata["capture_end_t"] = (i + 1) * 0.02
            await ec.process_frame(f, FrameDirection.DOWNSTREAM)

    asyncio.run(_run())
    assert ec.last_lag is not None
    lag_ms = ec.last_lag * 1000.0 / 16000.0
    assert 200.0 <= lag_ms <= 240.0, f"expected ~220 ms lag lock, got {lag_ms} ms"
    assert ec._level_erl is not None and ec._level_erl >= 0.03, f"ERL poisoned: {ec._level_erl}"
    assert ec.level_gated >= 30, f"expected >=30 level_gated frames on 220 ms echo, got {ec.level_gated}"

def test_high_rtt_jitter_window_gates_shifted_echo_without_blocking_double_talk():
    """On high-RTT links (>100 ms), +/-60 ms jitter window prevents echo leaks during ref dips."""
    rng = np.random.default_rng(153)
    ref = PlaybackRef(clock=lambda: 0.0)
    # 1.2 s playback: loud speech everywhere except a 60 ms inter-syllable dip at [0.58s, 0.64s]
    x = rng.normal(0, 5000, int(1.2 * 16000)).astype(np.float64)
    x[int(0.58 * 16000):int(0.64 * 16000)] = rng.normal(0, 30, int(0.06 * 16000))
    ref.write(np.clip(x, -32768, 32767).astype(np.int16).tobytes(), 16000, now=0.0)

    def _make_ec(jitter_ms: float) -> EchoCancelIn:
        ec = EchoCancelIn(
            ref, backend="mdf", taps_ms=480, maxlag_ms=360,
            res_rho=0.6, res_gain=0.0, level_k=4.0, level_lag_ms=60.0, level_tau_ms=20.0,
            level_jitter_ms=jitter_ms, level_jitter_rtt_ms=100.0,
        )
        ec.last_lag = int(0.220 * 16000)  # locked at 220 ms RTT
        # Prime ERL & envelope on 15 steady frames before the dip (t_end = 0.50 .. 0.78 s)
        for i in range(15):
            t_end = 0.50 + i * 0.02
            src_end = int(round((t_end - 0.220) * 16000))
            mic = x[src_end - 320:src_end] * 0.25
            ec._level_echo_dominated(mic, t_end)
        return ec

    ec_nojit = _make_ec(0.0)
    ec_jit = _make_ec(60.0)

    # Now step through t_end = 0.80, 0.82, 0.84, 0.86 s where (t_end - 0.220s) falls inside the dip
    # [0.58s, 0.64s], while actual arriving echo is jittered +50 ms early (from loud speech at 0.53..0.57s).
    leaked_nojit = 0
    leaked_jit = 0
    for t_end in (0.80, 0.82, 0.84, 0.86):
        src_end = int(round((t_end - 0.270) * 16000))  # +50 ms jittered echo from loud syllable
        mic_echo = x[src_end - 320:src_end] * 0.25
        if not ec_nojit._level_echo_dominated(mic_echo, t_end):
            leaked_nojit += 1
        if not ec_jit._level_echo_dominated(mic_echo, t_end):
            leaked_jit += 1

    assert leaked_nojit >= 1, "expected single-slice gate to leak during ref dip under +50 ms jitter"
    assert leaked_jit == 0, f"expected jitter-window gate to block all shifted echo frames, leaked {leaked_jit}"

    # Strong near-end double-talk (RMS ~6000) on top of the jittered echo must still break through
    t_dt = 0.88
    src_end = int(round((t_dt - 0.270) * 16000))
    mic_dt = x[src_end - 320:src_end] * 0.25 + rng.normal(0, 6000, 320)
    assert ec_jit._level_echo_dominated(mic_dt, t_dt) is False


def test_high_rtt_jitter_gate_env_prevents_false_dt_active_and_vs_dt_rms():
    """On high-RTT links (>100 ms), process_frame uses _level_gate_env for dt_active, copy_dt_guard,
    soft-knee latch, and vs_dt_rms so jitter dips don't falsely trigger fast barge-in or DT guards."""
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    rng = np.random.default_rng(154)
    ref = PlaybackRef(clock=lambda: 0.0)
    # 1.2 s playback: loud speech everywhere except a 60 ms inter-syllable dip at [0.58s, 0.64s]
    x = rng.normal(0, 5000, int(1.2 * 16000)).astype(np.float64)
    x[int(0.58 * 16000):int(0.64 * 16000)] = rng.normal(0, 30, int(0.06 * 16000))
    ref.write(np.clip(x, -32768, 32767).astype(np.int16).tobytes(), 16000, now=0.0)

    async def run_case(jitter_ms: float):
        ec = EchoCancelIn(
            ref, backend="mdf", taps_ms=480, maxlag_ms=360,
            res_rho=0.6, res_gain=0.05, level_k=4.0, level_lag_ms=60.0, level_tau_ms=20.0,
            level_jitter_ms=jitter_ms, level_jitter_rtt_ms=100.0,
            fg_reset_dt_guard=True, copy_dt_guard=True, postfilter_dt_scale=0.0,
        )
        ec.guard.process = lambda m, r, **kw: m.astype(np.float64)
        ec.last_lag = int(0.220 * 16000)  # locked at 220 ms RTT
        out_frames = []
        async def push(f, d): out_frames.append(f)
        ec.push_frame = push

        # Prime ERL & envelope on 15 steady echo frames before the dip (t_end = 0.50 .. 0.78 s)
        for i in range(15):
            t_end = 0.50 + i * 0.02
            src_end = int(round((t_end - 0.220) * 16000))
            mic = x[src_end - 320:src_end] * 0.25
            f = InputAudioRawFrame(audio=np.clip(mic, -32768, 32767).astype(np.int16).tobytes(),
                                   sample_rate=16000, num_channels=1)
            f.metadata["capture_end_t"] = t_end
            await ec.process_frame(f, FrameDirection.DOWNSTREAM)

        # Reset counters before the jittered dip window
        ec.fg_reset_dt_blocked = 0
        ec.fg_copy_dt_blocked = 0
        ec.postfilter_dt_scaled = 0
        out_frames.clear()

        # Step through t_end = 0.80, 0.82, 0.84, 0.86 s where exact-lag falls in dip [0.58, 0.64],
        # while actual arriving echo is +50 ms jittered from loud speech [0.53, 0.59].
        for t_end in (0.80, 0.82, 0.84, 0.86):
            src_end = int(round((t_end - 0.270) * 16000))
            mic = x[src_end - 320:src_end] * 0.25
            f = InputAudioRawFrame(audio=np.clip(mic, -32768, 32767).astype(np.int16).tobytes(),
                                   sample_rate=16000, num_channels=1)
            f.metadata["capture_end_t"] = t_end
            await ec.process_frame(f, FrameDirection.DOWNSTREAM)

        dip_vs_dt = sum(1 for f in out_frames if "vs_dt_rms" in (f.metadata or {}))
        dip_dt_blocked = ec.fg_reset_dt_blocked
        dip_pf_scaled = ec.postfilter_dt_scaled

        # Now inject strong near-end double-talk (RMS ~6000) on top of jittered echo
        out_frames.clear()
        t_dt = 0.88
        src_end = int(round((t_dt - 0.270) * 16000))
        mic_dt = x[src_end - 320:src_end] * 0.25 + rng.normal(0, 6000, 320)
        f_dt = InputAudioRawFrame(audio=np.clip(mic_dt, -32768, 32767).astype(np.int16).tobytes(),
                                  sample_rate=16000, num_channels=1)
        f_dt.metadata["capture_end_t"] = t_dt
        await ec.process_frame(f_dt, FrameDirection.DOWNSTREAM)
        dt_has_rms = any("vs_dt_rms" in (f.metadata or {}) for f in out_frames)
        return dip_vs_dt, dip_dt_blocked, dip_pf_scaled, dt_has_rms

    nojit_vs, nojit_blk, nojit_pf, _ = asyncio.run(run_case(0.0))
    jit_vs, jit_blk, jit_pf, jit_dt_rms = asyncio.run(run_case(60.0))

    assert nojit_vs >= 1 and nojit_blk >= 1 and nojit_pf >= 1, (
        f"expected exact-lag dip to falsely trip DT/vs_dt_rms, got vs={nojit_vs} blk={nojit_blk} pf={nojit_pf}"
    )
    assert jit_vs == 0, f"expected jitter gate_env to prevent false vs_dt_rms, got {jit_vs}"
    assert jit_blk == 0 and jit_pf == 0, f"expected jitter gate_env to prevent false dt_active, got blk={jit_blk} pf={jit_pf}"
    assert jit_dt_rms is True, "expected real strong double-talk to still set vs_dt_rms"


def test_echo_dominated_blocks_spurious_high_lag_jump_during_double_talk():
    """Once locked at local lag (~30 ms), double-talk or weak distant correlation must not jump
    last_lag to >100 ms (which would prematurely activate the high-RTT jitter window), while a
    genuine sustained echo-only RTT shift (>=0.30 corr for 2 frames) still re-locks."""
    rng = np.random.default_rng(155)
    ref = PlaybackRef(clock=lambda: 0.0)
    x = rng.normal(0, 5000, int(2.0 * 16000)).astype(np.float64)
    ref.write(np.clip(x, -32768, 32767).astype(np.int16).tobytes(), 16000, now=0.0)

    ec = EchoCancelIn(
        ref, backend="mdf", taps_ms=480, maxlag_ms=360,
        res_rho=0.6, res_gain=0.05, level_k=4.0, level_lag_ms=60.0, level_tau_ms=60.0,
        level_jitter_ms=60.0, level_jitter_rtt_ms=100.0,
    )
    # 1. Lock at 30 ms (480 samples) on 25 echo-only frames
    d_local = int(0.030 * 16000)
    for i in range(25):
        t_end = 0.50 + i * 0.02
        src_end = int(round(t_end * 16000)) - d_local
        mic = x[src_end - 320:src_end] * 0.5  # -6 dB echo
        ec._echo_dominated(mic, t_end, dt_active=False)
        ec._level_echo_dominated(mic, t_end)
    assert ec.last_lag is not None
    assert abs(ec.last_lag * 1000.0 / 16000.0 - 30.0) <= 5.0

    # 2. Inject double-talk that correlates strongly with a bogus 280 ms lag
    d_bogus = int(0.280 * 16000)
    for i in range(15):
        t_end = 1.00 + i * 0.02
        src_end = int(round(t_end * 16000)) - d_bogus
        mic_dt = x[src_end - 320:src_end] * 0.8 + rng.normal(0, 1500, 320)
        ec._echo_dominated(mic_dt, t_end, dt_active=True)
    # last_lag must remain locked near 30 ms (NOT jumped to 280 ms)
    assert abs(ec.last_lag * 1000.0 / 16000.0 - 30.0) <= 5.0, f"spurious DT lag jump: {ec.last_lag * 1000.0 / 16000.0} ms"
    assert ec.lag_jumps_blocked >= 1

    # 3. Genuine sustained echo-only RTT shift to 220 ms (strong correlation, dt_active=False) must re-lock
    d_3g = int(0.220 * 16000)
    for i in range(25):
        t_end = 1.30 + i * 0.02
        src_end = int(round(t_end * 16000)) - d_3g
        mic_3g = x[src_end - 320:src_end] * 0.35
        ec._echo_dominated(mic_3g, t_end, dt_active=False)
    assert abs(ec.last_lag * 1000.0 / 16000.0 - 220.0) <= 5.0, f"failed to re-lock on genuine shift: {ec.last_lag * 1000.0 / 16000.0} ms"


def _hf_echo_cancel(ref):
    """EchoCancelIn with HANDS_FREE_ECHO_DEFAULTS-style settings (ws_server preset)."""
    return EchoCancelIn(
        ref, backend="mdf", taps_ms=480, maxlag_ms=360, postfilter=1.0,
        res_rho=0.6, res_gain=0.0, level_k=4.0, level_lag_ms=60.0,
        level_cold_erle_db=10.0, level_cold_frames=3, level_max_ratio=0.75,
        level_soft_knee=True, fg_reset_dt_guard=True, fg_reset_ratio=1.5, fg_reset_frames=3,
    )


def _rtt_step_run(d1_ms: float, d2_ms: float, switch_t: float, seed: int = 156):
    """Drive process_frame with -12 dB RT60=400 ms reverberant echo of bursty playback
    (0.5 s speech / 0.5 s pause) whose path delay steps d1_ms -> d2_ms at switch_t.
    Returns (ec, [(t_end, last_lag_ms)])."""
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    rng = np.random.default_rng(seed)
    total = 7.0
    n = int(total * SR)
    x = np.convolve(rng.normal(0, 1, n), np.ones(4) / 4, mode="same")
    env = np.zeros(n)
    for k in range(int(total / 1.0) + 1):
        env[int(k * 1.0 * SR):int(k * 1.0 * SR) + int(0.5 * SR)] = 1.0
    x = x * env
    x *= 5000.0 / np.sqrt(np.mean(x[env > 0] ** 2))

    rt60 = 0.4
    nh = int(SR * rt60)
    tt = np.arange(nh) / SR
    h = np.random.default_rng(77).normal(0, 1, nh) * (10.0 ** (-3.0 * tt / rt60))
    h[0] = 0.0
    h *= 0.7 / np.sqrt(np.sum(h ** 2))
    h[0] = 0.7
    h /= np.sqrt(np.sum(h ** 2))
    gain = 10.0 ** (-12.0 / 20.0)

    ref = PlaybackRef(clock=lambda: 0.0)
    ref.write(np.clip(x, -32768, 32767).astype(np.int16).tobytes(), SR, now=0.0)
    ec = _hf_echo_cancel(ref)

    async def push(f, d):
        return None
    ec.push_frame = push

    trace = []

    async def drive():
        for i in range(int(6.0 / 0.02)):
            t_end = 0.5 + i * 0.02
            d = d1_ms if t_end < switch_t else d2_ms
            end = int(round((t_end - d / 1000.0) * SR))
            a = end - 320 - nh + 1
            seg = x[max(a, 0):end]
            if a < 0:
                seg = np.concatenate([np.zeros(-a), seg])
            mic = np.convolve(seg, h, mode="valid")[-320:] * gain
            f = InputAudioRawFrame(audio=np.clip(mic, -32768, 32767).astype(np.int16).tobytes(),
                                   sample_rate=SR, num_channels=1)
            f.metadata["capture_end_t"] = t_end
            await ec.process_frame(f, FrameDirection.DOWNSTREAM)
            trace.append((round(t_end, 2), None if ec.last_lag is None else ec.last_lag * 1000.0 / SR))

    asyncio.run(drive())
    return ec, trace


def _relock_delay_s(trace, switch_t, target_ms, tol_ms=15.0):
    for t, lag in trace:
        if t >= switch_t - 1e-6 and lag is not None and abs(lag - target_ms) <= tol_ms:
            return round(t - switch_t, 3)
    return None


def test_midcall_rtt_step_wifi_to_3g_relocks_despite_stale_old_lag_dt_flag():
    """Wi-Fi (~40 ms) -> 3G (~220 ms) step near the end of a playback burst: the old 40 ms lag's
    reference envelope goes silent while 3G echo is still arriving, so _lag_dt flags double-talk.
    The lag must still re-lock onto ~220 ms within the same burst (cycle 155 code stayed at 40 ms
    until the next burst, ~0.85 s)."""
    switch_t = 3.4
    ec, trace = _rtt_step_run(40.0, 220.0, switch_t)
    before = [lag for t, lag in trace if t < switch_t][-1]
    assert before is not None and abs(before - 40.0) <= 25.0, f"pre-step lag {before}"
    delay = _relock_delay_s(trace, switch_t, 220.0)
    assert delay is not None and delay <= 0.45, f"wifi->3g re-lock delay {delay}s trace={trace}"
    assert abs(trace[-1][1] - 220.0) <= 15.0


def test_midcall_rtt_step_3g_to_wifi_relocks_despite_stale_old_lag_dt_flag():
    """3G (~220 ms) -> Wi-Fi (~40 ms): after a pause the new Wi-Fi echo arrives while the old
    220 ms lag still points at silence, so _lag_dt flags double-talk; lag must re-lock to ~40 ms
    within ~0.35 s of the new echo onset (cycle 155 code needed ~0.6 s)."""
    switch_t = 2.6
    ec, trace = _rtt_step_run(220.0, 40.0, switch_t)
    before = [lag for t, lag in trace if t < switch_t][-1]
    assert before is not None and abs(before - 220.0) <= 25.0, f"pre-step lag {before}"
    delay = _relock_delay_s(trace, switch_t, 40.0, tol_ms=25.0)
    assert delay is not None and delay <= 0.55, f"3g->wifi re-lock delay {delay}s trace={trace}"
    assert abs(trace[-1][1] - 40.0) <= 25.0


def test_midcall_rtt_step_continuous_playback_both_directions():
    """Both directions re-lock and the double-talk lag-jump guard still counts blocked jumps."""
    for d1, d2 in ((40.0, 220.0), (220.0, 40.0)):
        ec, trace = _rtt_step_run(d1, d2, 3.0, seed=157)
        delay = _relock_delay_s(trace, 3.0, d2, tol_ms=25.0)
        assert delay is not None and delay <= 0.9, f"{d1}->{d2} re-lock delay {delay}"
        assert ec.lag_jumps_blocked >= 1


def test_cold_start_pre_arrival_noise_does_not_poison_erl_or_stamp_vs_dt_rms():
    """On high-RTT links (3G/4G), pre-arrival mic noise while mic_hist is already full and
    last_lag is None must not poison _level_erl down to ~0.0005 or falsely stamp vs_dt_rms."""
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    rng = np.random.default_rng(157)
    ref = PlaybackRef(clock=lambda: 0.0)
    x = rng.normal(0, 8000, int(2.0 * SR)).astype(np.float64)
    ref.write(np.clip(x, -32768, 32767).astype(np.int16).tobytes(), SR, now=0.50)

    ec = _hf_echo_cancel(ref)
    pushed = []

    async def push(f, d):
        pushed.append(f)
    ec.push_frame = push

    async def drive():
        # 1. Pre-fill mic_hist (25 frames = 500 ms > H=400 ms) with quiet ambient noise before TTS
        for i in range(25):
            t_end = 0.02 * (i + 1)
            mic = rng.normal(0, 250, 320)
            f = InputAudioRawFrame(audio=np.clip(mic, -32768, 32767).astype(np.int16).tobytes(),
                                   sample_rate=SR, num_channels=1)
            f.metadata["capture_end_t"] = t_end
            await ec.process_frame(f, FrameDirection.DOWNSTREAM)

        # 2. TTS starts at t=0.50s; for 10 frames (200 ms) before 3G echo arrives, mic only has ~250 RMS noise
        for i in range(10):
            t_end = 0.52 + 0.02 * i
            mic = rng.normal(0, 250, 320)
            f = InputAudioRawFrame(audio=np.clip(mic, -32768, 32767).astype(np.int16).tobytes(),
                                   sample_rate=SR, num_channels=1)
            f.metadata["capture_end_t"] = t_end
            await ec.process_frame(f, FrameDirection.DOWNSTREAM)

        assert ec.last_lag is None
        assert ec._level_erl is None, f"pre-arrival noise poisoned _level_erl={ec._level_erl}"
        assert all("vs_dt_rms" not in (fr.metadata or {}) for fr in pushed)

        # 3. Real -12 dB echo arrives at 220 ms lag; must lock and learn true ERL (~0.0625) without false vs_dt_rms
        d = int(0.220 * SR)
        for i in range(15):
            t_end = 0.72 + 0.02 * i
            src_end = int(round((t_end - 0.50) * SR)) - d
            mic = x[src_end - 320:src_end] * 0.25
            f = InputAudioRawFrame(audio=np.clip(mic, -32768, 32767).astype(np.int16).tobytes(),
                                   sample_rate=SR, num_channels=1)
            f.metadata["capture_end_t"] = t_end
            await ec.process_frame(f, FrameDirection.DOWNSTREAM)

    asyncio.run(drive())
    assert ec.last_lag is not None and abs(ec.last_lag * 1000.0 / SR - 220.0) <= 10.0
    assert ec._level_erl is not None and 0.03 <= ec._level_erl <= 0.15
    assert all("vs_dt_rms" not in (fr.metadata or {}) for fr in pushed)


def test_cold_start_lag_recovery_when_level_erl_is_none():
    """Before _level_erl is established, a bogus initial last_lag must recover immediately onto
    the true echo lag without incrementing lag_jumps_blocked."""
    rng = np.random.default_rng(1570)
    ref = PlaybackRef(clock=lambda: 0.0)
    x = rng.normal(0, 6000, int(1.5 * SR)).astype(np.float64)
    ref.write(np.clip(x, -32768, 32767).astype(np.int16).tobytes(), SR, now=0.0)

    ec = _hf_echo_cancel(ref)
    # Seed a bogus 10 ms initial lag while _level_erl is still None
    ec.last_lag = int(0.010 * SR)
    ec._level_erl = None

    d = int(0.200 * SR)
    for i in range(25):
        t_end = 0.30 + i * 0.02
        src_end = int(round(t_end * SR)) - d
        mic = x[src_end - 320:src_end] * 0.25
        ec._echo_dominated(mic, t_end, dt_active=False)

    assert ec.last_lag is not None and abs(ec.last_lag * 1000.0 / SR - 200.0) <= 5.0
    assert ec.lag_jumps_blocked == 0


def test_playback_ref_cut_active_lifecycle():
    """PlaybackRef.cut_active flips True on cut() and resets False when new TTS audio is written."""
    ref = PlaybackRef(clock=lambda: 0.0)
    assert ref.cut_active is False
    pcm = (np.ones(320, dtype=np.int16) * 2000).tobytes()
    ref.write(pcm, SR, now=0.0)
    assert ref.cut_active is False
    ref.cut(now=0.01)
    assert ref.cut_active is True
    # Empty write does not clear cut_active
    ref.write(b"", SR, now=0.02)
    assert ref.cut_active is True
    # Next TTS turn audio clears cut_active (re-arming level gate)
    ref.write(pcm, SR, now=0.03)
    assert ref.cut_active is False


def test_level_cut_release_prevents_post_bargein_speech_dropout_and_rearms():
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection
    """After ref.cut() (barge-in), old pre-cut reference audio at t_end - lag_s still yields a large
    level-gate envelope for ~200-240 ms on 3G links. With level_cut_release=True, EchoCancelIn
    releases the hard level gate while ref.cut_active is True so user speech is not zeroed mid-turn,
    and re-arms automatically once new TTS audio is written."""
    rng = np.random.default_rng(163)
    n_ref = int(1.0 * SR)
    ref_sig = rng.normal(0, 5000.0, n_ref)
    ref = PlaybackRef(clock=lambda: 0.0)
    ref.write(np.clip(ref_sig, -32768, 32767).astype(np.int16).tobytes(), SR, now=0.0)

    def _run(cut_release: bool):
        r = PlaybackRef(clock=lambda: 0.0)
        r.write(np.clip(ref_sig, -32768, 32767).astype(np.int16).tobytes(), SR, now=0.0)
        ec = EchoCancelIn(
            r, backend="mdf", taps_ms=480, maxlag_ms=360, postfilter=1.0,
            level_k=4.0, level_lag_ms=60.0, level_max_ratio=0.75,
            level_soft_knee=True, res_rho=None, res_gain=0.0,
            level_cut_release=cut_release,
        )
        ec._level_erl = 0.04
        ec.last_lag = int(0.22 * SR)  # 220 ms 3G lag
        out_rms = []

        async def push(f, d):
            if isinstance(f, InputAudioRawFrame):
                arr = np.frombuffer(f.audio, dtype=np.int16).astype(np.float64)
                out_rms.append(float(np.sqrt(np.mean(arr * arr))))
        ec.push_frame = push

        async def drive():
            # 1) Pre-cut playback: moderate user speech below level_k * erl * gate_env would be gated
            r.cut(now=0.50)
            # Post-cut frames at t=0.52..0.68 still see pre-cut ref at t_end - 0.22s = 0.30..0.46s
            speech = rng.normal(0, 1400.0, 320)
            for i in range(8):
                f = InputAudioRawFrame(
                    audio=np.clip(speech, -32768, 32767).astype(np.int16).tobytes(),
                    sample_rate=SR, num_channels=1,
                )
                f.metadata["capture_end_t"] = 0.52 + i * 0.02
                await ec.process_frame(f, FrameDirection.DOWNSTREAM)
            post_cut_rms = list(out_rms)
            # 2) New TTS turn starts -> cut_active resets False -> level gate re-arms
            r.write(np.clip(ref_sig, -32768, 32767).astype(np.int16).tobytes(), SR, now=0.70)
            assert r.cut_active is False
            rearm_rms = []
            for i in range(5):
                f = InputAudioRawFrame(
                    audio=np.clip(speech * 0.5, -32768, 32767).astype(np.int16).tobytes(),
                    sample_rate=SR, num_channels=1,
                )
                f.metadata["capture_end_t"] = 0.96 + i * 0.02
                prev_len = len(out_rms)
                await ec.process_frame(f, FrameDirection.DOWNSTREAM)
                rearm_rms.extend(out_rms[prev_len:])
            return ec, post_cut_rms, rearm_rms

        return asyncio.run(drive())

    ec_off, rms_off, _ = _run(False)
    ec_on, rms_on, rearm_on = _run(True)
    # Without level_cut_release, post-cut speech is heavily gated to ~0
    assert ec_off.level_gated > 0
    assert min(rms_off) < 50.0 and rms_off[-1] < 50.0
    # With level_cut_release, post-cut speech passes through intact and level_cut_released increments
    assert ec_on.level_cut_released > 0
    assert min(rms_on) > 800.0
    # After new TTS write, level gate re-arms and gates echo-level frames again
    assert ec_on.level_gated > 0
    assert min(rearm_on) < 50.0


def test_subfloor_raw_ratio_after_lag_lock_does_not_poison_erl():
    """Once last_lag is locked, a 3G UL drop/jitter quiet frame (<-23 dB raw_ratio) must not
    poison _erl_hist down toward 1e-4 and cause subsequent real echo to look like double-talk."""
    rng = np.random.default_rng(1640)
    ref = PlaybackRef(clock=lambda: 0.0)
    x = rng.normal(0, 8000.0, int(1.0 * SR)).astype(np.float64)
    ref.write(np.clip(x, -32768, 32767).astype(np.int16).tobytes(), SR, now=0.0)

    ec = _hf_echo_cancel(ref)
    ec.last_lag = int(0.150 * SR)
    # Seed 1 legitimate -12 dB echo frame (ERL ~0.0625)
    t_end = 0.40
    r_del = ref.read(t_end - 0.150, 320)
    ec._level_echo_dominated(r_del * 0.25, t_end)
    assert ec._level_erl is not None and 0.04 <= ec._level_erl <= 0.10
    n_before = len(ec._erl_hist)

    # Feed 4 quiet 3G drop/jitter frames (~250 RMS vs 8000 RMS ref -> raw_ratio ~0.001 < 0.005)
    for i in range(1, 5):
        quiet = rng.normal(0, 250.0, 320)
        ec._level_echo_dominated(quiet, t_end + i * 0.02)

    assert len(ec._erl_hist) == n_before
    assert ec._level_erl is not None and 0.04 <= ec._level_erl <= 0.10


def test_large_lag_jump_resets_poisoned_erl_and_tail():
    """When last_lag commits a >40 ms lag jump (e.g. wrong 150 ms initial 3G lag re-locking onto
    true 240 ms lag), stale/poisoned _erl_hist and _level_tail must reset so real echo at the
    new lag is immediately re-measured and gated instead of tripping false VAD barge-in."""
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    rng = np.random.default_rng(1641)
    ref = PlaybackRef(clock=lambda: 0.0)
    x = rng.normal(0, 8000.0, int(1.5 * SR)).astype(np.float64)
    ref.write(np.clip(x, -32768, 32767).astype(np.int16).tobytes(), SR, now=0.0)

    ec = _hf_echo_cancel(ref)
    # Simulate premature wrong initial lag (150 ms) with poisoned low ERL (0.0074)
    ec.last_lag = int(0.150 * SR)
    ec._erl_hist.extend([0.055, 0.007, 0.0074, 0.0076])
    ec._level_erl = 0.0074
    ec._level_tail = 6.5e10

    pushed: list[InputAudioRawFrame] = []

    async def push(f, d):
        if isinstance(f, InputAudioRawFrame):
            pushed.append(f)

    ec.push_frame = push

    async def drive():
        d = int(0.240 * SR)  # true 240 ms 3G lag
        for i in range(30):
            t_end = 0.40 + i * 0.02
            src_end = int(round(t_end * SR)) - d
            mic = x[src_end - 320:src_end] * 0.25  # true -12 dB echo (ERL ~0.0625)
            f = InputAudioRawFrame(
                audio=np.clip(mic, -32768, 32767).astype(np.int16).tobytes(),
                sample_rate=SR, num_channels=1,
            )
            f.metadata["capture_end_t"] = t_end
            await ec.process_frame(f, FrameDirection.DOWNSTREAM)

    asyncio.run(drive())

    # Lag jumped cleanly from 150 ms -> 240 ms and ERL recovered from 0.0074 -> ~0.0625
    assert ec.last_lag is not None and abs(ec.last_lag * 1000.0 / SR - 240.0) <= 5.0
    assert ec._level_erl is not None and 0.04 <= ec._level_erl <= 0.10
    # Steady-state frames after re-lock are gated (no loud un-gated echo leaking into VAD)
    tail_rms = [
        float(np.sqrt(np.mean(np.frombuffer(fr.audio, dtype=np.int16).astype(np.float64) ** 2)))
        for fr in pushed[-10:]
    ]
    assert max(tail_rms) < 100.0


def test_large_lag_jump_preserves_healthy_erl_across_handoff_and_jitter():
    """On a >40 ms lag jump (e.g. Wi-Fi 26 ms -> 3G 220 ms handoff or 45 ms 3G jitter step),
    lag-dependent reference envelopes must reset, but a healthy learned _level_erl consistent
    with echo at the new lag must be preserved so quiet onset frames cannot re-seed ERL to ~0.01."""
    rng = np.random.default_rng(1650)
    ref = PlaybackRef(clock=lambda: 0.0)
    x = rng.normal(0, 8000.0, int(1.5 * SR)).astype(np.float64)
    ref.write(np.clip(x, -32768, 32767).astype(np.int16).tobytes(), SR, now=0.0)

    ec = _hf_echo_cancel(ref)
    # Healthy Wi-Fi ERL (~0.0625 for -12 dB echo) locked at 26 ms
    ec.last_lag = int(0.026 * SR)
    ec._erl_hist.extend([0.060, 0.062, 0.063, 0.064, 0.061, 0.0625, 0.063])
    ec._level_erl = 0.0625
    ec._level_tail = 5.0e10
    ec._level_env = 5.0e10
    ec._level_gate_env = 5.0e10
    hist_len_before = len(ec._erl_hist)

    # Feed 25 frames of -12 dB echo at new 220 ms 3G lag (handoff +194 ms)
    d = int(0.220 * SR)
    for i in range(25):
        t_end = 0.40 + i * 0.02
        src_end = int(round(t_end * SR)) - d
        mic = x[src_end - 320:src_end] * 0.25
        ec._echo_dominated(mic, t_end, dt_active=False)

    # Lag jumped cleanly to 220 ms, envelopes reset, AND healthy _erl_hist/_level_erl preserved
    assert ec.last_lag is not None and abs(ec.last_lag * 1000.0 / SR - 220.0) <= 5.0
    assert ec._level_erl is not None and 0.05 <= ec._level_erl <= 0.08
    assert len(ec._erl_hist) == hist_len_before
    assert ec._level_tail == 0.0


def test_erl_ignores_trailing_edge_and_unaligned_3g_jitter_frames():
    """Trailing-edge decay frames (r_e < 0.5 * _level_tail) and high-RTT jitter-misaligned
    frames (lag > 100 ms, rho < 0.35) must not append low-biased ratios to _erl_hist."""
    rng = np.random.default_rng(1680)
    ref = PlaybackRef(clock=lambda: 0.0)
    x = np.zeros(int(1.2 * SR), dtype=np.float64)
    x[: int(0.5 * SR)] = rng.normal(0, 8000.0, int(0.5 * SR))
    # Trailing quiet segment (RMS ~1200 vs loud 8000)
    x[int(0.5 * SR) : int(0.8 * SR)] = rng.normal(0, 1200.0, int(0.3 * SR))
    ref.write(np.clip(x, -32768, 32767).astype(np.int16).tobytes(), SR, now=0.0)

    ec = _hf_echo_cancel(ref)
    ec.last_lag = int(0.220 * SR)  # 220 ms 3G lag (> 100 ms jitter RTT threshold)
    ec._erl_hist.extend([0.062, 0.063, 0.064, 0.063, 0.062])
    ec._level_erl = 0.063
    # Prime a large reverb tail from the loud syllable
    ec._level_tail = float(320 * 8000.0 ** 2)
    hist_before = list(ec._erl_hist)

    # 1) Trailing-edge frame (r_e << 0.5 * _level_tail): even with high rho, must be skipped
    t_trail = 0.52 + 0.220
    src_end = int(round((t_trail - 0.220) * SR))
    mic_trail = x[src_end - 320 : src_end] * 0.25
    ec._last_rho = 0.70
    ec._level_echo_dominated(mic_trail, t_trail)
    assert list(ec._erl_hist) == hist_before

    # 2) Active 3G frame but jitter-misaligned (rho < 0.35): must be skipped
    ec._level_tail = float(320 * 6000.0 ** 2)
    t_act = 0.30 + 0.220
    mic_misaligned = rng.normal(0, 900.0, 320)  # low-energy jitter valley
    ec._last_rho = 0.12
    ec._level_echo_dominated(mic_misaligned, t_act)
    assert list(ec._erl_hist) == hist_before
    assert ec._level_erl == 0.063


def test_strong_echo_correlation_breaks_poisoned_low_erl_dt_guard_deadlock():
    """If _level_erl was somehow poisoned low (e.g. 0.015 vs true 0.0625), strongly correlated
    echo (rho >= 0.45) within level_erl_cap must bypass dt_guard so _erl_hist recovers."""
    rng = np.random.default_rng(1681)
    ref = PlaybackRef(clock=lambda: 0.0)
    x = rng.normal(0, 8000.0, int(1.0 * SR)).astype(np.float64)
    ref.write(np.clip(x, -32768, 32767).astype(np.int16).tobytes(), SR, now=0.0)

    ec = _hf_echo_cancel(ref)
    ec.last_lag = int(0.220 * SR)
    ec._erl_hist.extend([0.015, 0.015, 0.015])
    ec._level_erl = 0.015

    d = int(0.220 * SR)
    for i in range(10):
        t_end = 0.35 + i * 0.02
        src_end = int(round(t_end * SR)) - d
        mic = x[src_end - 320 : src_end] * 0.25  # true -12 dB echo (ERL ~0.0625)
        ec._last_rho = 0.75
        ec._level_echo_dominated(mic, t_end)

    assert ec._level_erl is not None and 0.05 <= ec._level_erl <= 0.08


def test_vs_dt_rms_respects_level_max_ratio_cap_on_loud_echo():
    """Under loud echo (e.g. -6 dB, _level_erl=0.25) with level_k=4.0 and level_max_ratio=0.75,
    unmuted double-talk in [0.75, 1.0) * gate_env passes _level_echo_dominated and must also
    stamp vs_dt_rms, while -6 dB echo-only (~0.25 * gate_env) must still omit vs_dt_rms."""
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection
    rng = np.random.default_rng(1710)
    t_now = [0.0]
    ref = PlaybackRef(clock=lambda: t_now[0])
    x = rng.normal(0, 8000.0, int(1.0 * SR)).astype(np.float64)
    ref.write(np.clip(x, -32768, 32767).astype(np.int16).tobytes(), SR, now=0.0)

    ec = _hf_echo_cancel(ref)
    d = int(0.040 * SR)  # 40 ms echo lag
    pushed: list[InputAudioRawFrame] = []

    async def capture(frame, direction=FrameDirection.DOWNSTREAM):
        if isinstance(frame, InputAudioRawFrame):
            pushed.append(frame)

    ec.push_frame = capture

    async def run():
        # Prime 15 frames of -6 dB echo (gain=0.5 -> ERL ~0.25) so lag & _level_erl lock cleanly
        for i in range(25):
            t_end = 0.12 + i * 0.02
            t_now[0] = t_end
            src_end = int(round(t_end * SR)) - d
            mic_eo = np.clip(x[src_end - 320 : src_end] * 0.5, -32768, 32767).astype(np.int16)
            f = InputAudioRawFrame(audio=mic_eo.tobytes(), sample_rate=SR, num_channels=1)
            f.metadata["capture_end_t"] = t_end
            await ec.process_frame(f, FrameDirection.DOWNSTREAM)

        # Echo-only tail frames must NOT stamp vs_dt_rms
        assert ec._level_erl is not None and ec._level_erl >= 0.20
        assert all("vs_dt_rms" not in (fr.metadata or {}) for fr in pushed[-5:])

        # Now inject uncorrelated user speech so total mic energy sits in [0.78, 0.92] * gate_env
        # (above level_max_ratio=0.75, below uncapped level_k * _level_erl = 4.0 * 0.25 = 1.0)
        gate_env = ec._level_gate_env if ec._level_gate_env > 0.0 else ec._level_env
        target_mic_e = 0.85 * gate_env
        dt_stamped = 0
        for i in range(5):
            t_end = 0.42 + i * 0.02
            t_now[0] = t_end
            src_end = int(round(t_end * SR)) - d
            echo = x[src_end - 320 : src_end] * 0.5
            user = rng.normal(0, 1.0, 320)
            # Orthogonalize user against echo and scale so ||echo + user||^2 == target_mic_e
            user = user - (float(user @ echo) / (float(echo @ echo) + 1e-9)) * echo
            need_e = max(target_mic_e - float(echo @ echo), 1.0)
            user = user * float(np.sqrt(need_e / (float(user @ user) + 1e-9)))
            mic_dt = np.clip(echo + user, -32768, 32767).astype(np.int16)
            f = InputAudioRawFrame(audio=mic_dt.tobytes(), sample_rate=SR, num_channels=1)
            f.metadata["capture_end_t"] = t_end
            await ec.process_frame(f, FrameDirection.DOWNSTREAM)
            if "vs_dt_rms" in (pushed[-1].metadata or {}):
                dt_stamped += 1
        return dt_stamped

    dt_stamped = asyncio.run(run())
    assert dt_stamped >= 4, f"expected >=4/5 capped double-talk frames to stamp vs_dt_rms, got {dt_stamped}"


def test_vs_dt_rms_stamps_upper_soft_knee_and_omits_lower_soft_knee():
    """Verify upper soft-knee double-talk (_alpha >= 0.5, instantaneous _raw_gain >= 0.25) stamps
    vs_dt_rms with the soft-knee-attenuated residual RMS, while lower soft-knee (_alpha < 0.5)
    and echo-only omit vs_dt_rms."""
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection
    rng = np.random.default_rng(1730)
    t_now = [0.0]
    ref = PlaybackRef(clock=lambda: t_now[0])
    x = rng.normal(0, 12000.0, int(1.2 * SR)).astype(np.float64)
    ref.write(np.clip(x, -32768, 32767).astype(np.int16).tobytes(), SR, now=0.0)

    ec = _hf_echo_cancel(ref)
    d = int(0.040 * SR)
    pushed: list[InputAudioRawFrame] = []

    async def capture(frame, direction=FrameDirection.DOWNSTREAM):
        if isinstance(frame, InputAudioRawFrame):
            pushed.append(frame)

    ec.push_frame = capture

    def _make_dt_frame(t_end: float, target_mult: float) -> InputAudioRawFrame:
        src_end = int(round(t_end * SR)) - d
        echo = x[src_end - 320 : src_end] * 0.25  # -12 dB -> ERL ~0.0625
        gate_env = ec._level_gate_env if ec._level_gate_env > 0.0 else ec._level_env
        target_mic_e = target_mult * ec._level_erl * gate_env
        user = rng.normal(0, 1.0, 320)
        user = user - (float(user @ echo) / (float(echo @ echo) + 1e-9)) * echo
        need_e = max(target_mic_e - float(echo @ echo), 1.0)
        user = user * float(np.sqrt(need_e / (float(user @ user) + 1e-9)))
        mic_dt = np.clip(echo + user, -32768, 32767).astype(np.int16)
        f = InputAudioRawFrame(audio=mic_dt.tobytes(), sample_rate=SR, num_channels=1)
        f.metadata["capture_end_t"] = t_end
        return f

    async def run():
        # Prime 15 frames of -12 dB echo so lag & _level_erl (~0.0625) lock cleanly
        for i in range(15):
            t_end = 0.12 + i * 0.02
            t_now[0] = t_end
            src_end = int(round(t_end * SR)) - d
            mic_eo = np.clip(x[src_end - 320 : src_end] * 0.25, -32768, 32767).astype(np.int16)
            f = InputAudioRawFrame(audio=mic_eo.tobytes(), sample_rate=SR, num_channels=1)
            f.metadata["capture_end_t"] = t_end
            await ec.process_frame(f, FrameDirection.DOWNSTREAM)

        assert ec._level_erl is not None and 0.04 <= ec._level_erl <= 0.10
        assert all("vs_dt_rms" not in (fr.metadata or {}) for fr in pushed[-5:])

        # Lower soft-knee (~2.4x ERL, _alpha=0.2, _raw_gain=0.04 < 0.25): must NOT stamp vs_dt_rms
        lower_stamped = 0
        for i in range(4):
            t_end = 0.42 + i * 0.02
            t_now[0] = t_end
            await ec.process_frame(_make_dt_frame(t_end, 2.4), FrameDirection.DOWNSTREAM)
            if "vs_dt_rms" in (pushed[-1].metadata or {}):
                lower_stamped += 1

        # Upper soft-knee (~3.5x ERL, _alpha=0.75, _raw_gain=0.5625 >= 0.25): MUST stamp vs_dt_rms
        upper_stamped = 0
        upper_rms_vals: list[float] = []
        for i in range(4):
            t_end = 0.50 + i * 0.02
            t_now[0] = t_end
            await ec.process_frame(_make_dt_frame(t_end, 3.5), FrameDirection.DOWNSTREAM)
            md = pushed[-1].metadata or {}
            if "vs_dt_rms" in md:
                upper_stamped += 1
                upper_rms_vals.append(float(md["vs_dt_rms"]))

        return lower_stamped, upper_stamped, upper_rms_vals

    lower_stamped, upper_stamped, upper_rms_vals = asyncio.run(run())
    assert lower_stamped == 0, f"expected lower soft-knee to omit vs_dt_rms, got {lower_stamped}/4"
    assert upper_stamped >= 3, f"expected >=3/4 upper soft-knee frames to stamp vs_dt_rms, got {upper_stamped}/4"
    assert all(v >= 1000.0 for v in upper_rms_vals) and max(upper_rms_vals) >= 2500.0, f"unexpected upper soft-knee vs_dt_rms: {upper_rms_vals}"


def test_vs_dt_rms_stamps_during_tts_pause_when_gate_env_decays():
    """Once lag and _level_erl are locked, strong unattenuated near-end speech arriving during a
    brief TTS inter-word/clause pause (_dt_gate_env <= 1e6) must still stamp vs_dt_rms while
    quiet silence frames during that same pause omit vs_dt_rms."""
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    rng = np.random.default_rng(1740)
    t_now = [0.0]
    ref = PlaybackRef(clock=lambda: t_now[0])
    # 0.5 s of active TTS followed by 1.0 s of silence (inter-clause pause)
    x_speech = rng.normal(0, 10000.0, int(0.7 * SR)).astype(np.float64)
    x_pause = np.zeros(int(1.5 * SR), dtype=np.float64)
    x = np.concatenate([x_speech, x_pause])
    ref.write(np.clip(x, -32768, 32767).astype(np.int16).tobytes(), SR, now=0.0)

    ec = _hf_echo_cancel(ref)
    d = int(0.040 * SR)
    pushed: list[InputAudioRawFrame] = []

    async def capture(frame, direction=FrameDirection.DOWNSTREAM):
        if isinstance(frame, InputAudioRawFrame):
            pushed.append(frame)

    ec.push_frame = capture

    async def run():
        # Prime 25 frames of -12 dB echo so lag & _level_erl lock cleanly
        for i in range(25):
            t_end = 0.12 + i * 0.02
            t_now[0] = t_end
            src_end = int(round(t_end * SR)) - d
            mic_eo = np.clip(x[src_end - 320 : src_end] * 0.25, -32768, 32767).astype(np.int16)
            f = InputAudioRawFrame(audio=mic_eo.tobytes(), sample_rate=SR, num_channels=1)
            f.metadata["capture_end_t"] = t_end
            await ec.process_frame(f, FrameDirection.DOWNSTREAM)

        assert ec._level_erl is not None and ec.last_lag is not None

        # Advance through TTS pause until _level_gate_env decays <= 1e6 with quiet mic
        quiet_stamped = 0
        for i in range(55):
            t_end = 0.76 + i * 0.02
            t_now[0] = t_end
            quiet = np.zeros(320, dtype=np.int16)
            f = InputAudioRawFrame(audio=quiet.tobytes(), sample_rate=SR, num_channels=1)
            f.metadata["capture_end_t"] = t_end
            await ec.process_frame(f, FrameDirection.DOWNSTREAM)
            if max(ec._level_gate_env, ec._level_env) <= 1e6 and "vs_dt_rms" in (pushed[-1].metadata or {}):
                quiet_stamped += 1

        assert max(ec._level_gate_env, ec._level_env) <= 1e6, f"expected decayed gate_env, got {ec._level_gate_env}"

        # Now inject 4 frames of strong near-end speech (~10000 RMS) during the TTS pause
        pause_dt_vals: list[float] = []
        for i in range(4):
            t_end = 1.88 + i * 0.02
            t_now[0] = t_end
            speech = np.clip(rng.normal(0, 10000.0, 320), -32768, 32767).astype(np.int16)
            f = InputAudioRawFrame(audio=speech.tobytes(), sample_rate=SR, num_channels=1)
            f.metadata["capture_end_t"] = t_end
            await ec.process_frame(f, FrameDirection.DOWNSTREAM)
            md = pushed[-1].metadata or {}
            if "vs_dt_rms" in md:
                pause_dt_vals.append(float(md["vs_dt_rms"]))

        return quiet_stamped, pause_dt_vals

    quiet_stamped, pause_dt_vals = asyncio.run(run())
    assert quiet_stamped == 0, f"quiet pause frames must not stamp vs_dt_rms, got {quiet_stamped}"
    assert len(pause_dt_vals) == 4 and all(v >= 6000.0 for v in pause_dt_vals), f"expected 4 pause speech vs_dt_rms >= 6000, got {pause_dt_vals}"


def test_corr_hit_rejects_loud_near_end_speech_while_keeping_echo_gated():
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def go():
        rng = np.random.default_rng(175)
        ref = PlaybackRef(clock=lambda: 0.0)
        n_frames = 35
        x = rng.normal(0, 3500, n_frames * 320)
        ref.write(x.astype(np.int16).tobytes(), 16000, now=0.0)
        d = 960  # 60 ms lag
        echo = np.concatenate([np.zeros(d), x[:-d]]) * 0.25  # -12 dB (ERL ~ 0.0625)
        mic = echo.copy()
        # Frame 30: loud near-end speech that happens to correlate strongly with playback
        # (2.5x playback amplitude -> m_e / rc_e ~ 6.25 >> eff_ratio and level_erl_cap).
        mic[30 * 320:31 * 320] = 2.5 * x[30 * 320 - d:31 * 320 - d]


def test_playback_ref_handles_odd_empty_bad_sr_and_nonfinite_inputs():
    ref = PlaybackRef(keep_s=float("nan"), clock=lambda: 10.0)
    assert ref.keep_s == 3.0

    # Empty, odd-length, and bad sample rates must not crash or append empty segments
    ref.write(b"", 16000, now=10.0)
    ref.write(b"\x01", 16000, now=10.0)
    ref.write(b"\x01\x02\x03\x04", 0, now=10.0)
    ref.write(b"\x01\x02\x03\x04", -16000, now=10.0)
    ref.write(b"\x01\x02\x03\x04", float("nan"), now=10.0)
    assert ref.segs == []

    # Odd-length chunk with valid samples trims only the dangling trailing byte
    s3 = np.array([1000, -1000, 500], dtype=np.int16).tobytes() + b"\xff"
    ref.write(s3, 16000, now=float("nan"))  # falls back to clock() == 10.0
    assert len(ref.segs) == 1 and len(ref.segs[0][1]) == 3

    # read() with negative/zero n or non-finite t_end returns zeros cleanly
    assert len(ref.read(10.01, 0)) == 0
    assert len(ref.read(10.01, -5)) == 0
    z = ref.read(float("nan"), 16)
    assert len(z) == 16 and float(np.max(np.abs(z))) == 0.0

    # cut() at segment start drops empty slices
    ref.cut(now=10.0)
    assert ref.segs == [] and ref.cut_active is True


def test_echo_cancel_in_sanitizes_bad_config_and_malformed_frames():
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    ref = PlaybackRef(clock=lambda: 50.0)
    ec = EchoCancelIn(
        ref=ref,
        backend="  MDF  ",
        maxlag_ms=float("nan"),
        hist_ms=0.0,
        level_tau_ms=0.0,
        level_k=4.0,
        res_gain=float("inf"),
        res_rho=0.6,
        level_cold_erle_db=float("nan"),
        level_cold_frames=0,
        level_soft_knee_release=float("nan"),
        level_soft_knee_max_ratio=float("inf"),
    )
    assert ec.backend == "mdf"
    assert ec.L > 0 and ec.H > 0 and ec.level_tau_ms >= 1.0
    assert 0.0 <= ec.res_gain <= 1.0
    assert ec.level_cold_erle_db is None and ec._unlock_ratio is None
    assert ec.level_cold_frames >= 1

    pushed = []
    async def _cap(frame, direction=FrameDirection.DOWNSTREAM):
        pushed.append(frame)
    ec.push_frame = _cap

    async def _run():
        # Empty and 1-byte frames pass through safely without crashing or incrementing frames
        await ec.process_frame(InputAudioRawFrame(audio=b"", sample_rate=16000, num_channels=1), FrameDirection.DOWNSTREAM)
        await ec.process_frame(InputAudioRawFrame(audio=b"\x7f", sample_rate=16000, num_channels=1), FrameDirection.DOWNSTREAM)
        assert ec.frames == 0 and len(pushed) == 2

        # Odd-length PCM frame with non-finite capture_end_t trims trailing byte and ignores bad timestamp
        pcm = (np.ones(320, dtype=np.int16) * 200).tobytes() + b"\x01"
        f = InputAudioRawFrame(audio=pcm, sample_rate=16000, num_channels=1)
        f.metadata = {"capture_end_t": float("nan")}
        await ec.process_frame(f, FrameDirection.DOWNSTREAM)
        assert ec.frames == 1 and ec.stamped == 0
        assert len(pushed[-1].audio) == 640
        assert np.isfinite(ec.proc_ms_max)

    asyncio.run(_run())


def test_echo_cancel_postfilter_erl_nonfinite_guard():
    ref = PlaybackRef(clock=lambda: 0.0)
    ec_nan = EchoCancelIn(ref, postfilter_erl_ref=float("nan"), postfilter_erl_max_scale=float("nan"))
    assert ec_nan.postfilter_erl_ref is None
    assert ec_nan.postfilter_erl_max_scale == 1.5

    ec_inf = EchoCancelIn(ref, postfilter_erl_ref=float("inf"), postfilter_erl_max_scale=float("inf"))
    assert ec_inf.postfilter_erl_ref is None
    assert ec_inf.postfilter_erl_max_scale == 1.5

    ec_bad = EchoCancelIn(ref, postfilter_erl_ref="bad", postfilter_erl_max_scale="bad")
    assert ec_bad.postfilter_erl_ref is None
    assert ec_bad.postfilter_erl_max_scale == 1.5

    ec_lo = EchoCancelIn(ref, postfilter_erl_ref=-1.0, postfilter_erl_max_scale=0.2)
    assert ec_lo.postfilter_erl_ref == 1e-6
    assert ec_lo.postfilter_erl_max_scale == 1.0


def test_build_processors_echo_env_malformed_and_nonfinite_fallback(monkeypatch):
    import math
    import loop as wl

    monkeypatch.setenv("VS_VAD", "silero")
    monkeypatch.setenv("VS_ECHO_GUARD", "mdf")
    bad_env = {
        "VS_ECHO_TAPS_MS": "nan",
        "VS_ECHO_RES_K": "inf",
        "VS_ECHO_RES_RHO": "2.5",
        "VS_ECHO_RES_GAIN": "-inf",
        "VS_ECHO_MAXLAG_MS": "abc",
        "VS_ECHO_LEVEL_K": "-1.0",
        "VS_ECHO_LEVEL_TAU_MS": "0",
        "VS_ECHO_LEVEL_LAG_MS": "-5",
        "VS_ECHO_LEVEL_COLD_ERLE_DB": "nan",
        "VS_ECHO_LEVEL_COLD_FRAMES": "3.5",
        "VS_ECHO_LEVEL_COLD_TOTAL_DB": "inf",
        "VS_ECHO_RES_GAIN_ERL_REF": "0",
        "VS_ECHO_LEVEL_ERL_CAP": "bad",
        "VS_ECHO_LEVEL_ERL_PEAK_RATIO": "-0.5",
        "VS_ECHO_LEVEL_MAX_RATIO": "nan",
        "VS_ECHO_LEVEL_SOFT_KNEE_FLOOR": "-2",
        "VS_ECHO_LEVEL_SOFT_KNEE_RELEASE": "1.5",
        "VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF": "-1",
        "VS_ECHO_LEVEL_SOFT_KNEE_MAX_RATIO": "0.01",
        "VS_ECHO_FG_RESET_RATIO": "0",
        "VS_ECHO_FG_RESET_FRAMES": "0",
        "VS_ECHO_COPY_RATIO": "-0.2",
        "VS_ECHO_COPY_ERLE": "inf",
        "VS_ECHO_COPY_DT_K": "abc",
        "VS_ECHO_MU": "0",
        "VS_ECHO_PSD_BETA": "1.5",
        "VS_ECHO_FLOOR_RMS": "-10",
        "VS_ECHO_POSTFILTER": "nan",
        "VS_ECHO_POSTFILTER_DT_SCALE": "-1",
        "VS_ECHO_DT_BYPASS_RATIO": "2.0",
        "VS_ECHO_DT_BYPASS_MIN_ERL": "nan",
        "VS_ECHO_POSTFILTER_ERL_REF": "inf",
        "VS_ECHO_POSTFILTER_ERL_MAX_SCALE": "0.5",
    }
    for k, v in bad_env.items():
        monkeypatch.setenv(k, v)

    procs = wl.build_processors()
    ec = next(p for p in procs if isinstance(p, EchoCancelIn))
    assert ec.backend == "mdf"
    assert ec.res_k is None
    assert ec.res_rho is None
    assert ec.res_gain == 0.1
    assert ec.level_k is None
    assert ec.level_tau_ms == 60.0
    assert ec.level_lag_ms == 60.0
    assert ec.level_cold_erle_db is None
    assert ec.level_cold_frames == 3
    assert ec.level_cold_total_db is None
    assert ec.res_gain_erl_ref is None
    assert ec.level_erl_cap == 0.25
    assert ec.level_erl_peak_ratio == 0.5
    assert ec.level_max_ratio is None
    assert ec.level_soft_knee_floor == 2.0
    assert ec.level_soft_knee_release == 0.0
    assert ec.level_soft_knee_erl_ref is None
    assert ec.level_soft_knee_max_ratio is None
    assert ec.copy_dt_k is None
    assert ec.postfilter == 0.0
    assert ec.postfilter_dt_scale is None
    assert ec.dt_bypass_ratio is None
    assert ec.dt_bypass_min_erl is None
    assert ec.postfilter_erl_ref is None
    assert ec.postfilter_erl_max_scale == 1.5
    assert math.isfinite(ec.postfilter_erl_max_scale)


def test_build_processors_echo_env_valid_overrides(monkeypatch):
    import loop as wl

    monkeypatch.setenv("VS_VAD", "silero")
    monkeypatch.setenv("VS_ECHO_GUARD", " MDF ")
    monkeypatch.setenv("VS_ECHO_TAPS_MS", "320")
    monkeypatch.setenv("VS_ECHO_MAXLAG_MS", "360")
    monkeypatch.setenv("VS_ECHO_LEVEL_K", "4.0")
    monkeypatch.setenv("VS_ECHO_LEVEL_COLD_FRAMES", "5")
    monkeypatch.setenv("VS_ECHO_FG_RESET_FRAMES", "4")
    monkeypatch.setenv("VS_ECHO_POSTFILTER", "0.75")
    monkeypatch.setenv("VS_ECHO_POSTFILTER_ERL_REF", "0.12")
    monkeypatch.setenv("VS_ECHO_POSTFILTER_ERL_MAX_SCALE", "2.25")
    monkeypatch.setenv("VS_ECHO_LEVEL_SOFT_KNEE", "1")
    monkeypatch.setenv("VS_ECHO_DUAL", "0")

    procs = wl.build_processors()
    ec = next(p for p in procs if isinstance(p, EchoCancelIn))
    assert ec.backend == "mdf"
    assert ec.L == int(SR * 360 / 1000)
    assert ec.level_k == 4.0
    assert ec.level_cold_frames == 5
    assert ec.postfilter == 0.75
    assert ec.postfilter_erl_ref == 0.12
    assert ec.postfilter_erl_max_scale == 2.25
    assert ec.level_soft_knee is True
def test_cycle555_echo_cancel_overflow_memoryview_metadata_and_tap_guards():
    import array
    import asyncio
    from pipecat.frames.frames import InputAudioRawFrame, InterruptionFrame, TTSAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection
    from echo_cancel import EchoCancelIn, PlaybackRef, playback_tap

    # Non-callable clock falls back safely; huge ints & np.bool_ do not raise OverflowError
    ref = PlaybackRef(keep_s=10**400, clock="not-callable")  # type: ignore[arg-type]
    assert ref.keep_s == 3.0 and callable(ref.clock)

    # Typed memoryview (int16 array) and tiny/huge sample_rate guards
    pcm_arr = array.array("h", [1000, -1000, 2000, -2000] * 40)
    ref.write(memoryview(pcm_arr), SR, now=1.0)
    y = ref.read(1.0 + len(pcm_arr) / SR, len(pcm_arr))
    assert np.allclose(y, np.asarray(pcm_arr, dtype=np.float64))
    # Tiny/huge sample rates are ignored without OOM
    segs_before = len(ref.segs)
    ref.write(memoryview(pcm_arr), 1e-12, now=2.0)  # type: ignore[arg-type]
    ref.write(memoryview(pcm_arr), 1e9, now=2.0)  # type: ignore[arg-type]
    assert len(ref.segs) == segs_before

    # Extreme finite timestamps in cut() and read() must not raise OverflowError
    ref_ext = PlaybackRef(keep_s=3.0, clock=lambda: 0.0)
    ref_ext.segs.append((-1e308, np.ones(320, dtype=np.float64)))
    ref_ext.cut(now=1e308)
    out_ext = ref_ext.read(1e308, 320)
    assert len(out_ext) == 320 and np.all(np.isfinite(out_ext))

    # Extreme negative dB in level_cold_erle_db / level_cold_total_db must not overflow 10**(-db/10)
    ec = EchoCancelIn(
        ref,
        backend="unknown-backend",
        level_cold_erle_db=-5000.0,
        level_cold_total_db=-5000.0,
        maxlag_ms=10**400,
        hist_ms=np.bool_(True),  # type: ignore[arg-type]
        level_cold_frames=10**400,
    )
    assert ec.backend == "nlms"
    assert ec._unlock_ratio is not None and np.isfinite(ec._unlock_ratio)
    assert ec._unlock_total_ratio is not None and np.isfinite(ec._unlock_total_ratio)
    assert ec.level_cold_frames == 3

    # process_frame handles typed memoryview audio and non-dict metadata safely
    async def run():
        pushed = []

        async def capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        ec.push_frame = capture
        fr = InputAudioRawFrame(audio=b"\x00\x00", sample_rate=SR, num_channels=1)
        fr.audio = memoryview(pcm_arr)  # type: ignore[assignment]
        fr.metadata = "bad-metadata"  # type: ignore[assignment]
        await ec.process_frame(fr, FrameDirection.DOWNSTREAM)
        assert len(pushed) == 1 and isinstance(pushed[0], InputAudioRawFrame)
        assert len(pushed[0].audio) == len(pcm_arr) * 2

    asyncio.run(run())

    # playback_tap ignores non-callable inner safely
    tap = playback_tap(ref, inner="not-callable")
    tap(TTSAudioRawFrame(audio=bytes(320 * 2), sample_rate=SR, num_channels=1))
    tap(InterruptionFrame())

def test_cycle568_released_memoryview_returns_none_in_pcm16_bytes():
    from echo_cancel import _pcm16_bytes
    mv = memoryview(bytearray(b"\x01\x02\x03\x04"))
    mv.release()
    assert _pcm16_bytes(mv) is None
    ref = PlaybackRef(clock=lambda: 0.0)
    ref.write(mv, 16000)
    assert ref.segs == []



def test_cycle584_echo_cancel_and_playback_tap_disconnect_cancel_reset():
    import asyncio
    from pipecat.frames.frames import CancelFrame, InputAudioRawFrame, InterruptionFrame, TTSAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection
    from echo_cancel import EchoCancelIn, PlaybackRef, SR, playback_tap

    ref = PlaybackRef(clock=lambda: 1.0)
    ec = EchoCancelIn(ref, taps_ms=40)
    tap = playback_tap(ref)

    async def _run():
        pushed = []

        async def capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        ec.push_frame = capture

        # Seed PlaybackRef and EchoCancelIn state
        tap(TTSAudioRawFrame(audio=b"\x10\x00" * 320, sample_rate=SR, num_channels=1))
        assert len(ref.segs) == 1
        await ec.process_frame(
            InputAudioRawFrame(audio=b"\x10\x00" * 320, sample_rate=SR, num_channels=1),
            FrameDirection.DOWNSTREAM,
        )
        assert float(ec.guard.mic_hist @ ec.guard.mic_hist) > 0.0

        # Disconnect InterruptionFrame resets EchoCancelIn and PlaybackRef
        f_disc = InterruptionFrame()
        f_disc.metadata = {"source": "disconnect"}
        await ec.process_frame(f_disc, FrameDirection.DOWNSTREAM)
        assert ref.segs == []
        assert ref.play_end == 0.0
        assert float(ec.guard.mic_hist @ ec.guard.mic_hist) == 0.0
        assert any(f is f_disc for f in pushed)

        # playback_tap resets completely on CancelFrame and disconnect InterruptionFrame
        tap(TTSAudioRawFrame(audio=b"\x10\x00" * 320, sample_rate=SR, num_channels=1))
        assert len(ref.segs) == 1
        tap(CancelFrame())
        assert ref.segs == [] and ref.play_end == 0.0

        tap(TTSAudioRawFrame(audio=b"\x10\x00" * 320, sample_rate=SR, num_channels=1))
        assert len(ref.segs) == 1
        tap(f_disc)
        assert ref.segs == [] and ref.play_end == 0.0

        # CancelFrame through EchoCancelIn resets and forwards
        tap(TTSAudioRawFrame(audio=b"\x10\x00" * 320, sample_rate=SR, num_channels=1))
        await ec.process_frame(CancelFrame(), FrameDirection.DOWNSTREAM)
        assert ref.segs == []
        assert any(isinstance(f, CancelFrame) for f in pushed)

    asyncio.run(_run())

def test_cycle612_echo_cancel_reset_syncs_reset_copies_from_guard():
    import asyncio
    from pipecat.frames.frames import CancelFrame, InputAudioRawFrame, TTSAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    ref = PlaybackRef()
    ec = EchoCancelIn(ref, level_cold_erle_db=6.0, level_cold_frames=1)

    async def _run():
        pushed = []

        async def capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        ec.push_frame = capture

        # Simulate prior session where the guard accumulated foreground copies
        ec.guard.copies = 5
        ec.guard.resets = 2
        await ec.process_frame(CancelFrame(), FrameDirection.DOWNSTREAM)
        assert ec._last_resets == 2
        assert ec._reset_copies == 5
        assert ec._aec_converged is False

        # On a fresh playback frame after reset (with no new foreground copy yet),
        # _aec_converged must NOT prematurely unlock just because guard.copies > 0.
        ref.write((np.ones(320, dtype=np.int16) * 4000).tobytes(), SR)
        await ec.process_frame(
            InputAudioRawFrame(audio=b"\x00\x00" * 320, sample_rate=SR, num_channels=1),
            FrameDirection.DOWNSTREAM,
        )
        assert ec._aec_converged is False

    asyncio.run(_run())

def test_cycle616_echo_cancel_and_playback_tap_reset_on_end_frame():
    import asyncio
    from echo_cancel import playback_tap
    from pipecat.frames.frames import EndFrame, InputAudioRawFrame, TTSAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    ref = PlaybackRef()
    ec = EchoCancelIn(ref)
    tap = playback_tap(ref)

    async def _run():
        pushed = []

        async def capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        ec.push_frame = capture

        # Seed PlaybackRef and EchoCancelIn state
        tap(TTSAudioRawFrame(audio=b"\x10\x00" * 320, sample_rate=SR, num_channels=1))
        assert len(ref.segs) == 1
        await ec.process_frame(
            InputAudioRawFrame(audio=b"\x10\x00" * 320, sample_rate=SR, num_channels=1),
            FrameDirection.DOWNSTREAM,
        )
        assert float(ec.guard.mic_hist @ ec.guard.mic_hist) > 0.0

        # EndFrame through EchoCancelIn resets filter + PlaybackRef and forwards EndFrame
        end = EndFrame()
        await ec.process_frame(end, FrameDirection.DOWNSTREAM)
        assert ref.segs == []
        assert ref.play_end == 0.0
        assert float(ec.guard.mic_hist @ ec.guard.mic_hist) == 0.0
        assert any(f is end for f in pushed)

        # playback_tap resets PlaybackRef on EndFrame
        tap(TTSAudioRawFrame(audio=b"\x10\x00" * 320, sample_rate=SR, num_channels=1))
        assert len(ref.segs) == 1
        tap(EndFrame())
        assert ref.segs == [] and ref.play_end == 0.0

    asyncio.run(_run())


def test_cycle641_playback_ref_read_bounds_huge_n_and_postfilter_cap():
    ref = PlaybackRef(clock=lambda: 0.0)
    # Huge n must be clamped rather than attempting multi-GB allocation
    buf = ref.read(1.0, 10**12)
    assert len(buf) == SR * 600
    ec = EchoCancelIn(ref, backend="mdf", postfilter=1e308)
    assert ec.postfilter == 1e6 and ec.guard.postfilter == 1e6


def test_cycle680_echo_cancel_and_playback_tap_reset_on_mode_switch():
    import asyncio
    from echo_cancel import playback_tap
    from pipecat.frames.frames import InputAudioRawFrame, InterruptionFrame, TTSAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    ref = PlaybackRef()
    ec = EchoCancelIn(ref)
    tap = playback_tap(ref)

    async def _run():
        pushed = []

        async def capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        ec.push_frame = capture

        # Seed PlaybackRef and EchoCancelIn state
        tap(TTSAudioRawFrame(audio=b"\x10\x00" * 320, sample_rate=SR, num_channels=1))
        assert len(ref.segs) == 1
        await ec.process_frame(
            InputAudioRawFrame(audio=b"\x10\x00" * 320, sample_rate=SR, num_channels=1),
            FrameDirection.DOWNSTREAM,
        )
        assert float(ec.guard.mic_hist @ ec.guard.mic_hist) > 0.0

        # mode_switch InterruptionFrame resets EchoCancelIn + PlaybackRef and forwards frame
        sw = InterruptionFrame()
        sw.metadata["source"] = "mode_switch"
        await ec.process_frame(sw, FrameDirection.DOWNSTREAM)
        assert ref.segs == []
        assert ref.play_end == 0.0
        assert float(ec.guard.mic_hist @ ec.guard.mic_hist) == 0.0
        assert any(f is sw for f in pushed)

        # playback_tap resets PlaybackRef on mode_switch InterruptionFrame (not just cut)
        tap(TTSAudioRawFrame(audio=b"\x10\x00" * 320, sample_rate=SR, num_channels=1))
        assert len(ref.segs) == 1
        tap(sw)
        assert ref.segs == [] and ref.play_end == 0.0 and ref.cut_active is True

    asyncio.run(_run())


def test_cycle716_echo_cancel_pcm_cap_seg_cap_and_tap_isolation():
    from echo_cancel import PlaybackRef, _MAX_PCM_BYTES, _MAX_SEGS, _pcm16_bytes, playback_tap
    from pipecat.frames.frames import TTSAudioRawFrame

    # Oversized PCM buffer is clamped to _MAX_PCM_BYTES (even-aligned)
    huge = bytearray(_MAX_PCM_BYTES + 1025)
    mv = _pcm16_bytes(huge)
    assert mv is not None and len(mv) == _MAX_PCM_BYTES and len(mv) % 2 == 0

    # PlaybackRef.segs is bounded to _MAX_SEGS even under bursty future writes
    t = 100.0
    ref = PlaybackRef(keep_s=3.0, clock=lambda: t)
    chunk = b"\x01\x00" * 16
    for _ in range(_MAX_SEGS + 25):
        ref.write(chunk, 16000, now=t)
    assert len(ref.segs) == _MAX_SEGS

    # playback_tap isolates throwing inner callbacks while still recording playback
    ref2 = PlaybackRef(keep_s=3.0, clock=lambda: 10.0)
    calls = []
    def boom(frame):
        calls.append(frame)
        raise RuntimeError("inner sink boom")
    tap = playback_tap(ref2, inner=boom)
    tap(TTSAudioRawFrame(audio=b"\x10\x00" * 32, sample_rate=16000, num_channels=1))
    assert len(calls) == 1
    assert len(ref2.segs) == 1


def test_cycle727_echo_cancel_mapping_metadata_and_playback_tap_reset():
    """Cycle 727: EchoCancelIn and playback_tap accept MappingProxyType metadata for capture_end_t and resets."""
    import asyncio
    from types import MappingProxyType
    import numpy as np
    from pipecat.frames.frames import InputAudioRawFrame, InterruptionFrame
    from pipecat.processors.frame_processor import FrameDirection
    from echo_cancel import EchoCancelIn, PlaybackRef, playback_tap

    ref = PlaybackRef(clock=lambda: 1.0)
    ref.write(np.full(320, 1000, dtype=np.int16).tobytes(), 16000, now=0.5)
    assert len(ref.segs) == 1 and ref.play_end > 0.0

    # playback_tap resets on MappingProxyType disconnect InterruptionFrame
    tap = playback_tap(ref)
    disc = InterruptionFrame()
    disc.metadata = MappingProxyType({"source": "disconnect"})
    tap(disc)
    assert len(ref.segs) == 0 and ref.play_end == 0.0

    async def _run():
        ref2 = PlaybackRef(clock=lambda: 1.0)
        ref2.write(np.full(320, 1000, dtype=np.int16).tobytes(), 16000, now=0.5)
        ec = EchoCancelIn(ref2)
        out = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            out.append(frame)

        ec.push_frame = _capture

        # MappingProxyType metadata with capture_end_t increments stamped and propagates metadata
        f_in = InputAudioRawFrame(audio=b"\x00\x00" * 320, sample_rate=16000, num_channels=1)
        f_in.metadata = MappingProxyType({"capture_end_t": 0.75, "custom": "ok"})
        await ec.process_frame(f_in, FrameDirection.DOWNSTREAM)
        assert ec.stamped == 1
        assert len(out) == 1
        assert out[0].metadata.get("capture_end_t") == 0.75
        assert out[0].metadata.get("custom") == "ok"

        # MappingProxyType mode_switch InterruptionFrame resets EchoCancelIn and ref2
        sw = InterruptionFrame()
        sw.metadata = MappingProxyType({"source": "mode_switch"})
        await ec.process_frame(sw, FrameDirection.DOWNSTREAM)
        assert len(ref2.segs) == 0 and ref2.play_end == 0.0
        assert ec.stamped == 1

    asyncio.run(_run())


def test_cycle742_vs_dt_rms_sanitizes_nonfinite_residual():
    import asyncio
    import numpy as np
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection
    from echo_cancel import EchoCancelIn, PlaybackRef

    class _NaNGuard:
        def process(self, mic, ref, **_kw):
            out = np.full(len(mic), np.nan, dtype=np.float64)
            out[0] = np.inf
            return out
        def reset(self):
            pass

    async def _run():
        ref = PlaybackRef()
        ec = EchoCancelIn(ref=ref, level_k=2.0, level_soft_knee=True)
        ec.guard = _NaNGuard()
        ec._level_erl = 0.1
        ec._level_env = 1e8
        ec._level_gate_env = 1e8
        ec._level_lag_locked = True
        pushed = []
        async def _push(f, d=FrameDirection.DOWNSTREAM):
            pushed.append(f)
        ec.push_frame = _push  # type: ignore[method-assign]
        mic = (np.full(320, 8000, dtype=np.int16)).tobytes()
        frame = InputAudioRawFrame(audio=mic, sample_rate=16000, num_channels=1)
        await ec.process_frame(frame, FrameDirection.DOWNSTREAM)
        assert len(pushed) == 1
        md = pushed[0].metadata
        if "vs_dt_rms" in md:
            assert np.isfinite(md["vs_dt_rms"])

    asyncio.run(_run())


def test_erle_stats_accumulate_during_playback_only():
    import asyncio, numpy as np, time
    from echo_cancel import EchoCancelIn, PlaybackRef
    from pipecat.frames.frames import InputAudioRawFrame
    ref = PlaybackRef()
    ec = EchoCancelIn(ref)
    assert ec.erle_stats()["erle_aec_db"] is None and ec.erle_stats()["playback_frames"] == 0
    rng = np.random.default_rng(1)
    pushed = []
    async def _push(f, d=None):
        pushed.append(f)
    ec.push_frame = _push
    async def run():
        for _ in range(60):
            spk = (rng.standard_normal(320) * 3000).astype(np.int16)
            now = time.perf_counter()
            ref.write(spk.tobytes(), 16000, now=now)
            mic = (spk.astype(np.float64) * 0.25).astype(np.int16)
            f = InputAudioRawFrame(audio=mic.tobytes(), sample_rate=16000, num_channels=1)
            f.metadata["capture_end_t"] = now
            from pipecat.processors.frame_processor import FrameDirection
            await EchoCancelIn.process_frame(ec, f, FrameDirection.DOWNSTREAM)
    asyncio.run(run())
    st = ec.erle_stats()
    assert st["playback_frames"] > 0
    assert st["erle_aec_db"] is not None and st["erle_aec_db"] >= 0.0
    assert st["erle_total_db"] is not None and st["erle_total_db"] >= 0.0


def test_erle_echo_only_windows_bucket():
    from echo_cancel import EchoCancelIn, PlaybackRef
    ec = EchoCancelIn(PlaybackRef())
    assert ec.erle_stats()["echo_only"] is None
    ec.erle_near_windows = [[10.0, 11.0], [20.0, float("inf")]]
    assert not ec._erle_echo_only(10.5)
    assert not ec._erle_echo_only(9.9)      # inside pre margin
    assert not ec._erle_echo_only(11.3)     # inside post margin
    assert ec._erle_echo_only(12.0)
    assert not ec._erle_echo_only(25.0)     # open window
    assert ec.erle_stats()["echo_only"]["frames"] == 0
