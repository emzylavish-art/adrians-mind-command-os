"""Cycle 860: barge-in combo is in HANDS_FREE_ECHO_DEFAULTS and still yields to explicit overrides."""
from ws_server import HANDS_FREE_ECHO_DEFAULTS, apply_hands_free_echo_defaults

COMBO = {
    "VS_VAD_BOOST_STOP_SECS": "0.4",
    "VS_VAD_BOOST_START_GRACE": "1",
    "VS_ACOUSTIC_VAD_MIN_DT_RMS": "4000",
    "VS_ACOUSTIC_VAD_STALE_DT_MS": "500",
    "VS_ACOUSTIC_FAST_DT_PEAK_MIN": "5400",
}


def test_cycle860_combo_in_defaults():
    for k, v in COMBO.items():
        assert HANDS_FREE_ECHO_DEFAULTS[k] == v


def test_cycle860_override_wins():
    env = {"VS_ACOUSTIC_FAST_DT_PEAK_MIN": "0", "VS_VAD_BOOST_START_GRACE": "0"}
    applied = apply_hands_free_echo_defaults(env)
    assert env["VS_ACOUSTIC_FAST_DT_PEAK_MIN"] == "0" and env["VS_VAD_BOOST_START_GRACE"] == "0"
    assert "VS_ACOUSTIC_FAST_DT_PEAK_MIN" not in applied and applied["VS_VAD_BOOST_STOP_SECS"] == "0.4"
