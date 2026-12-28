"""Cycle 909: hands-free post-barge-in VAD window default is 2.5 s and yields to an explicit override."""
from ws_server import HANDS_FREE_ECHO_DEFAULTS, apply_hands_free_echo_defaults


def test_cycle909_boost_ms_in_defaults():
    assert HANDS_FREE_ECHO_DEFAULTS["VS_VAD_BOOST_MS"] == "2500"


def test_cycle909_boost_ms_applied_and_override_wins():
    env = {}
    assert apply_hands_free_echo_defaults(env)["VS_VAD_BOOST_MS"] == "2500"
    env = {"VS_VAD_BOOST_MS": "1500"}
    applied = apply_hands_free_echo_defaults(env)
    assert env["VS_VAD_BOOST_MS"] == "1500" and "VS_VAD_BOOST_MS" not in applied
