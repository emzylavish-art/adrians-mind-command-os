import numpy as np
from echo_guard import EchoGuard, SR


def test_delayed_echo_is_not_user_and_new_voice_is():
    rng = np.random.default_rng(0)
    ref = (rng.standard_normal(SR) * 3000).astype(np.int16)
    g = EchoGuard(max_lag_ms=200)
    g.push_playback(ref.tobytes())
    d = int(0.08 * SR)
    echo = 0.1 * np.concatenate([np.zeros(d), ref[:-d].astype(np.float32)])
    w = int(0.2 * SR)
    assert not g.is_user(echo[-w:])
    other = rng.standard_normal(w) * 300
    assert g.is_user(echo[-w:] + other)


def test_nlms_explains_multitap_echo():
    from echo_guard import NlmsEchoGuard
    rng = np.random.default_rng(1)
    ref = rng.standard_normal(SR) * 3000
    ir = np.zeros(400); ir[40] = 0.3; ir[200] = 0.15; ir[390] = -0.1
    echo = np.convolve(ref, ir)[:SR]
    g = NlmsEchoGuard(taps_ms=30, window_ms=100)
    g.process(echo, ref)
    assert not g.is_user()
    g.adapt = False
    g.process(echo[-1600:] + rng.standard_normal(1600) * 1000, ref[-1600:])
    assert g.is_user()


def test_dual_does_not_leak_when_mic_has_no_echo():
    from echo_guard import NlmsEchoGuard
    rng = np.random.default_rng(2)
    ref = rng.standard_normal(SR) * 3000
    user = rng.standard_normal(SR) * 3000     # uncorrelated near-end talk, no echo at all
    g = NlmsEchoGuard(taps_ms=30, dual=True)
    out = np.concatenate([g.process(user[i:i + 320], ref[i:i + 320]) for i in range(0, SR, 320)])
    assert np.allclose(out, user)             # foreground never took the double-talk-adapted weights


def test_dual_still_cancels_echo():
    from echo_guard import NlmsEchoGuard
    rng = np.random.default_rng(4)
    ref = rng.standard_normal(SR) * 3000
    ir = np.zeros(400); ir[40] = 0.3; ir[200] = 0.15
    echo = np.convolve(ref, ir)[:SR]
    g = NlmsEchoGuard(taps_ms=30, dual=True)
    for i in range(0, SR, 320):
        g.process(echo[i:i + 320], ref[i:i + 320])
    assert g.copies > 0 and g.residual_ratio() < 0.1


def test_copy_erle_copies_at_least_as_often():
    import numpy as np
    from echo_guard import NlmsEchoGuard
    rng = np.random.default_rng(7)
    ref = rng.normal(0, 3000, 16000 * 2)
    mic = np.concatenate([np.zeros(960), ref[:-960]]) * 0.25
    old = NlmsEchoGuard(taps_ms=120, dual=True); new = NlmsEchoGuard(taps_ms=120, dual=True, copy_erle=0.5)
    for i in range(0, len(ref), 320):
        old.process(mic[i:i + 320], ref[i:i + 320]); new.process(mic[i:i + 320], ref[i:i + 320])
    assert new.copies >= old.copies and new.residual_ratio() < 0.5


def test_mdf_cancels_reverb_echo_and_preserves_doubletalk():
    from echo_guard import MdfEchoGuard
    rng = np.random.default_rng(21)
    # Speech-like colored reference (AR1)
    raw = rng.standard_normal(SR * 4) * 3000
    ref = np.zeros_like(raw)
    for i in range(1, len(raw)):
        ref[i] = 0.85 * ref[i - 1] + 0.5 * raw[i]
    # 60 ms delay + 400 ms RT60 reverb tail
    delay = int(0.06 * SR)
    n_ir = int(0.4 * SR)
    t = np.arange(n_ir) / float(SR)
    tail = np.random.default_rng(77).normal(0, 1, n_ir) * 10 ** (-3 * t / 0.4)
    tail[0] = 0.0
    tail *= 0.7 / np.sqrt((tail ** 2).sum())
    ir = tail; ir[0] = 0.7
    ir /= np.sqrt((ir ** 2).sum())
    full_ir = np.concatenate([np.zeros(delay), ir]) * (10 ** (-12.0 / 20.0))
    echo = np.convolve(ref, full_ir)[:len(ref)]
    user = np.zeros_like(echo)
    user[2 * SR:3 * SR] = rng.standard_normal(SR) * np.sqrt(np.mean(echo[SR:2 * SR] ** 2))
    mic = echo + user
    g = MdfEchoGuard(taps_ms=480, dual=True, postfilter=0.5)
    out = np.concatenate([g.process(mic[i:i + 320], ref[i:i + 320]) for i in range(0, len(mic), 320)])
    erle_pre = 10 * np.log10((np.mean(echo[SR // 2:2 * SR] ** 2) + 1e-9) / (np.mean(out[SR // 2:2 * SR] ** 2) + 1e-9))
    erle_post = 10 * np.log10((np.mean(echo[3 * SR:4 * SR] ** 2) + 1e-9) / (np.mean(out[3 * SR:4 * SR] ** 2) + 1e-9))
    corr_u = np.corrcoef(out[2 * SR:3 * SR], user[2 * SR:3 * SR])[0, 1]
    assert g.copies > 0 and erle_pre > 10.0 and erle_post > 10.0 and corr_u > 0.92


def test_mdf_dual_does_not_leak_without_echo():
    from echo_guard import MdfEchoGuard
    rng = np.random.default_rng(22)
    ref = rng.standard_normal(SR) * 3000
    user = rng.standard_normal(SR) * 3000
    g = MdfEchoGuard(taps_ms=200, dual=True)
    out = np.concatenate([g.process(user[i:i + 320], ref[i:i + 320]) for i in range(0, SR, 320)])
    assert np.allclose(out, user)


def test_mdf_fg_reset_syncs_res_hist():
    from echo_guard import MdfEchoGuard
    rng = np.random.default_rng(23)
    ref = rng.standard_normal(SR) * 3000
    mic = rng.standard_normal(SR) * 1000
    g = MdfEchoGuard(taps_ms=200, dual=True)
    g.adapt = False
    # Seed both W and Wf with diverged weights so shadow isn't better and efg > 1.1 * em triggers a reset
    g.W[:] = 2.0
    g.Wf[:] = 2.0
    g.process(mic[:320], ref[:320])
    assert g.resets == 1
    # Keep W diverged; because reset synced res_hist to mic_hist, subsequent frames must NOT cascade-reset
    for i in range(320, 320 * 10, 320):
        g.process(mic[i:i + 320], ref[i:i + 320])
    assert g.resets == 1

def test_mdf_skips_silent_ref_onset_and_recovers_cold_shadow_divergence():
    from echo_guard import MdfEchoGuard
    rng = np.random.default_rng(24)
    g = MdfEchoGuard(taps_ms=200, dual=True, floor_rms=30.0)
    # Leading near-zero TTS onset frames (rms ~2) with ~280 RMS room noise must not adapt W
    for _ in range(5):
        ref_quiet = rng.standard_normal(320) * 2.0
        mic_noise = rng.standard_normal(320) * 280.0
        g.process(mic_noise, ref_quiet)
    assert float(np.abs(g.W).max()) == 0.0

    # Cold-start shadow divergence (Wf == 0, efg == em, ebg > 2 * em) must reset W back to Wf
    g.adapt = False
    g.W[:] = 5.0
    ref_loud = rng.standard_normal(320) * 3000.0
    mic_sig = rng.standard_normal(320) * 500.0
    g.process(mic_sig, ref_loud)
    assert float(np.abs(g.W).max()) == 0.0

def test_mdf_skips_fg_reset_on_silent_ref_tail():
    from echo_guard import MdfEchoGuard
    rng = np.random.default_rng(25)
    g = MdfEchoGuard(taps_ms=200, dual=True, floor_rms=30.0)
    g.adapt = False
    # Prime X_hist with active playback, then set a converged Wf before the silent tail
    ref_active = rng.standard_normal(320) * 3000.0
    g.process(ref_active * 0.25, ref_active)
    g.Wf[:] = 0.25
    g.W[:] = 0.25
    prev_resets = g.resets
    # Playback ends (silent reference tail rms ~3) while late room tail/noise remains on mic
    for _ in range(5):
        ref_tail = rng.standard_normal(320) * 3.0
        mic_tail = rng.standard_normal(320) * 150.0
        g.process(mic_tail, ref_tail)
    assert g.resets == prev_resets
    assert float(np.abs(g.Wf).max()) > 0.0


def test_mdf_fg_reset_hysteresis_and_allow_flag():
    from echo_guard import MdfEchoGuard
    rng = np.random.default_rng(26)
    ref = rng.standard_normal(SR) * 3000
    mic = rng.standard_normal(SR) * 1000
    g = MdfEchoGuard(taps_ms=200, dual=True, fg_reset_ratio=1.5, fg_reset_frames=3)
    g.adapt = False
    g.W[:] = 2.0
    g.Wf[:] = 2.0
    # Blocked by allow_fg_reset=False (double-talk): must not reset or accumulate streak
    for i in range(0, 320 * 4, 320):
        g.process(mic[i:i + 320], ref[i:i + 320], allow_fg_reset=False)
    assert g.resets == 0 and float(np.abs(g.Wf).max()) > 0.0
    # Allowed: requires 3 consecutive frames before resetting
    g.process(mic[320 * 4:320 * 5], ref[320 * 4:320 * 5], allow_fg_reset=True)
    g.process(mic[320 * 5:320 * 6], ref[320 * 5:320 * 6], allow_fg_reset=True)
    assert g.resets == 0
    g.process(mic[320 * 6:320 * 7], ref[320 * 6:320 * 7], allow_fg_reset=True)
    assert g.resets == 1 and float(np.abs(g.Wf).max()) == 0.0



def test_mdf_postfilter_scale_bypasses_and_preserves_ef():
    from echo_guard import MdfEchoGuard
    rng = np.random.default_rng(27)
    ref = rng.standard_normal(SR) * 3000.0
    user = rng.standard_normal(SR) * 1500.0
    mic = 0.5 * ref + user
    g_full = MdfEchoGuard(taps_ms=200, dual=True, postfilter=1.5)
    g_scale = MdfEchoGuard(taps_ms=200, dual=True, postfilter=1.5)
    g_nopf = MdfEchoGuard(taps_ms=200, dual=True, postfilter=0.0)
    for g in (g_full, g_scale, g_nopf):
        g.adapt = False
        g.W[0] = g.Wf[0] = 0.5
    out_full, out_zero, out_nopf = [], [], []
    for i in range(0, 320 * 10, 320):
        out_full.append(g_full.process(mic[i:i + 320], ref[i:i + 320], postfilter_scale=1.0))
        out_zero.append(g_scale.process(mic[i:i + 320], ref[i:i + 320], postfilter_scale=0.0))
        out_nopf.append(g_nopf.process(mic[i:i + 320], ref[i:i + 320]))
    assert np.allclose(np.concatenate(out_zero), np.concatenate(out_nopf))
    ef_rms = float(np.sqrt(np.mean(np.concatenate(out_zero) ** 2)))
    pf_rms = float(np.sqrt(np.mean(np.concatenate(out_full) ** 2)))
    assert ef_rms > pf_rms * 1.1
    # Switching back to postfilter_scale=1.0 stays finite and clean
    tail = g_scale.process(mic[320 * 10:320 * 11], ref[320 * 10:320 * 11], postfilter_scale=1.0)
    assert np.all(np.isfinite(tail))


def test_echo_guard_handles_empty_odd_bytes_nan_and_bad_config():
    g = EchoGuard(ref_ms=float("nan"), max_lag_ms=-10.0, lag_step_ms=0.0, threshold=float("inf"))
    assert len(g.ref) >= 1 and g.max_lag == 0 and g.step >= 1 and g.threshold == 0.5
    # Empty & odd-length playback must not crash
    g.push_playback(b"")
    g.push_playback(b"\x01")
    g.push_playback(b"\x01\x02\x03")
    g.push_playback(np.zeros(0, dtype=np.float32))
    g.push_playback(np.array([np.nan, np.inf, -np.inf, 1000.0], dtype=np.float32))
    assert np.all(np.isfinite(g.ref))
    assert g.residual_ratio(np.zeros(0, dtype=np.float32)) == 0.0
    r = g.residual_ratio(np.array([np.nan, np.inf, 500.0, -500.0], dtype=np.float32))
    assert 0.0 <= r <= 1.0
    g.reset()
    assert float(np.abs(g.ref).max()) == 0.0


def test_nlms_and_mdf_handle_nan_empty_and_mismatched_lengths():
    from echo_guard import MdfEchoGuard, NlmsEchoGuard

    nlms = NlmsEchoGuard(taps_ms=float("nan"), mu=-1.0, window_ms=0.0, floor_rms=0.0, threshold=float("nan"))
    assert nlms.L >= 1 and nlms.win >= 1 and nlms.mu == 0.0 and nlms.delta > 0.0 and nlms.threshold == 0.5
    assert len(nlms.process(np.zeros(0), np.zeros(0))) == 0
    bad_mic = np.array([np.nan, np.inf, -np.inf, 1000.0, -1000.0], dtype=np.float64)
    short_ref = np.array([500.0, np.nan], dtype=np.float64)
    out_n = nlms.process(bad_mic, short_ref)
    assert len(out_n) == len(bad_mic) and np.all(np.isfinite(out_n))
    assert 0.0 <= nlms.residual_ratio() <= 1.0

    mdf = MdfEchoGuard(taps_ms=-5.0, block_ms=float("nan"), mu=float("inf"), window_ms=-1.0,
                       floor_rms=-10.0, psd_beta=2.0, postfilter=1.0, postfilter_floor=-0.5,
                       fg_reset_ratio=0.0, fg_reset_frames=0)
    assert mdf.B >= 1 and mdf.M >= 1 and mdf.win >= 1 and mdf.delta > 0.0
    assert 0.0 <= mdf.psd_beta <= 1.0 and 0.0 <= mdf.postfilter_floor <= 1.0 and mdf.fg_reset_frames >= 1
    assert len(mdf.process(np.zeros(0), np.zeros(0))) == 0
    mic_block = np.full(mdf.B, 1000.0, dtype=np.float64)
    mic_block[0] = np.nan; mic_block[1] = np.inf
    out_m = mdf.process(mic_block, short_ref, postfilter_scale=float("nan"))
    assert len(out_m) == mdf.B and np.all(np.isfinite(out_m))
    assert 0.0 <= mdf.residual_ratio() <= 1.0


def test_echo_guard_typed_memoryview_and_overflow_inputs_stay_finite():
    import array
    from echo_guard import EchoGuard, MdfEchoGuard, NlmsEchoGuard

    g = EchoGuard(ref_ms=100, max_lag_ms=20)
    pcm_arr = array.array("h", [1000, -1000, 2000, -2000, 3000])
    g.push_playback(memoryview(pcm_arr))
    assert np.allclose(g.ref[-5:], np.array([1000, -1000, 2000, -2000, 3000], dtype=np.float32))

    # Huge finite float64 values whose dot products overflow to inf must never poison weights with NaN
    huge = np.full(320, 1e200, dtype=np.float64)
    with np.errstate(over="ignore", invalid="ignore"):
        nlms = NlmsEchoGuard(taps_ms=20, window_ms=20, dual=True)
        out_n = nlms.process(huge, huge)
        assert len(out_n) == len(huge)
        assert np.all(np.isfinite(nlms.w)) and np.all(np.isfinite(nlms.wf))
        assert 0.0 <= nlms.residual_ratio() <= 1.0

        mdf = MdfEchoGuard(taps_ms=40, block_ms=20.0, window_ms=20, dual=True)
        out_m = mdf.process(huge, huge)
        assert len(out_m) == len(huge)
        assert np.all(np.isfinite(mdf.W)) and np.all(np.isfinite(mdf.Wf))
        assert 0.0 <= mdf.residual_ratio() <= 1.0
def test_cycle555_echo_guard_bool_overflow_bounds_and_postfilter_guards():
    from echo_guard import EchoGuard, MdfEchoGuard, NlmsEchoGuard

    # Huge ints and np.bool_ must not raise OverflowError or slip through as 1.0
    g = EchoGuard(ref_ms=10**400, max_lag_ms=np.bool_(True), lag_step_ms=10**400, threshold=np.bool_(False))
    assert len(g.ref) == int(SR * 1500.0 / 1000)
    assert g.max_lag == int(SR * 300.0 / 1000)
    assert g.threshold == 0.5

    # Huge finite ms values are bounded so they cannot OOM
    g_hi = EchoGuard(ref_ms=1e12, max_lag_ms=1e12, lag_step_ms=1e12)
    assert len(g_hi.ref) == int(SR * 60_000.0 / 1000)

    # _sanitize_1d rejects None, bool arrays, strings, and huge-int lists cleanly
    g.push_playback(None)  # type: ignore[arg-type]
    g.push_playback(np.array([True, False, True]))
    g.push_playback([10**400])  # type: ignore[arg-type]
    g.push_playback("not-audio")  # type: ignore[arg-type]
    assert float(np.abs(g.ref).max()) == 0.0
    assert g.residual_ratio(np.array([True, False])) == 0.0
    assert g.residual_ratio([10**400]) == 0.0  # type: ignore[arg-type]

    # NLMS & MDF floor_rms / block_ms / taps_ms overflow and OOM bounds
    nlms = NlmsEchoGuard(taps_ms=10**400, window_ms=np.int64(100), floor_rms=1e200)
    assert np.isfinite(nlms.delta) and nlms.win == int(SR * 100 / 1000)
    assert len(nlms.process([True, False], [True, False])) == 0  # type: ignore[arg-type]

    mdf = MdfEchoGuard(taps_ms=480, block_ms=1e-3, floor_rms=1e200, postfilter=1.0, fg_reset_frames=10**400)
    assert mdf.B == int(round(SR * 1.0 / 1000.0))
    assert np.isfinite(mdf.delta) and np.isfinite(mdf.ref_floor_e)
    assert mdf.fg_reset_frames == 1

    # MDF postfilter with huge finite float64 signals must stay finite (no NaN from squared overflow)
    huge = np.full(320, 1e200, dtype=np.float64)
    mdf_pf = MdfEchoGuard(taps_ms=40, block_ms=20.0, window_ms=20, dual=True, postfilter=1.0)
    with np.errstate(over="ignore", invalid="ignore"):
        out = mdf_pf.process(huge, huge, postfilter_scale=1.0)
    assert len(out) == len(huge) and np.all(np.isfinite(out))

def test_cycle568_echo_guard_memoryview_sanitize_and_released_playback():
    from echo_guard import _sanitize_1d
    raw_mv = memoryview(b"\x01\x02\x03\x04")
    assert len(_sanitize_1d(raw_mv, np.float32)) == 0

    g = EchoGuard(ref_ms=100, max_lag_ms=20)
    assert g.residual_ratio(raw_mv) == 0.0

    rel_mv = memoryview(bytearray(b"\x01\x02\x03\x04"))
    rel_mv.release()
    g.push_playback(rel_mv)
    assert float(np.max(np.abs(g.ref))) == 0.0



def test_cycle641_echo_guard_bounds_mu_and_postfilter_overflow():
    from echo_guard import MdfEchoGuard, NlmsEchoGuard

    nlms = NlmsEchoGuard(mu=1e308)
    assert nlms.mu == 1e6

    mdf = MdfEchoGuard(mu=1e308, postfilter=1e308)
    assert mdf.mu == 1e6 and mdf.postfilter == 1e6
    mic = np.linspace(-2000.0, 2000.0, mdf.B, dtype=np.float64)
    ref = np.linspace(-1000.0, 1000.0, mdf.B, dtype=np.float64)
    out = mdf.process(mic, ref, postfilter_scale=1e308)
    assert len(out) == mdf.B and np.all(np.isfinite(out))


def test_cycle716_echo_guard_oversized_playback_and_process_bounds():
    import echo_guard as eg
    from echo_guard import EchoGuard, MdfEchoGuard, NlmsEchoGuard

    # EchoGuard.push_playback pre-slices oversized bytes to ref ring length
    g = EchoGuard(ref_ms=10, max_lag_ms=2)  # 160 samples = 320 bytes
    big_pcm = (np.arange(1000, dtype=np.int16)).tobytes()
    g.push_playback(big_pcm)
    assert len(g.ref) == 160
    assert g.ref[-1] == 999.0 and g.ref[0] == 840.0

    # NlmsEchoGuard and MdfEchoGuard clamp inputs exceeding _MAX_PROCESS_SAMPLES
    orig_max = eg._MAX_PROCESS_SAMPLES
    try:
        eg._MAX_PROCESS_SAMPLES = 320
        mic = np.ones(640, dtype=np.float64) * 500.0
        ref = np.ones(640, dtype=np.float64) * 500.0
        nlms = NlmsEchoGuard(taps_ms=20, window_ms=20)
        out_n = nlms.process(mic, ref)
        assert len(out_n) == 320 and np.all(np.isfinite(out_n))

        mdf = MdfEchoGuard(taps_ms=40, block_ms=20.0, window_ms=20)
        out_m = mdf.process(mic, ref)
        assert len(out_m) == 320 and np.all(np.isfinite(out_m))
    finally:
        eg._MAX_PROCESS_SAMPLES = orig_max


def test_cycle742_echo_guard_residual_ratio_overflow_safe():
    import numpy as np
    from echo_guard import EchoGuard

    g = EchoGuard(ref_ms=100, max_lag_ms=10, lag_step_ms=1.0)
    # Large finite float32 values whose dot-product squares overflow float64 when multiplied
    big = np.full(160, 1e38, dtype=np.float32)
    g.ref[-160:] = big
    r = g.residual_ratio(big)
    assert np.isfinite(r)
    assert 0.0 <= r <= 1.0
