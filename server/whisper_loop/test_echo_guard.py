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
