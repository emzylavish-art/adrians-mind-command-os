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
