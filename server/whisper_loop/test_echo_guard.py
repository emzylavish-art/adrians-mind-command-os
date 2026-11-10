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
