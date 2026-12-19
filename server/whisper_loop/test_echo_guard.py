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
