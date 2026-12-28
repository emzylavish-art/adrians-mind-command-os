F="server/pipecat/ws_server.py"
s=open(F).read()
a='''    "VS_ACOUSTIC_FAST_DT_PEAK_MIN": "5400",
})'''
b='''    "VS_ACOUSTIC_FAST_DT_PEAK_MIN": "5400",
    # cycle 909: post-barge-in VAD window 1.5 s -> 2.5 s (c908 paired 48/48 vs c907 47/48 lost-t3; c909 fresh seeds 48/48)
    "VS_VAD_BOOST_MS": "2500",
})'''
assert s.count(a)==1
open(F,"w").write(s.replace(a,b))
open("server/pipecat/test_c909_boost_ms_default.py","w").write('''"""Cycle 909: hands-free post-barge-in VAD window default is 2.5 s and yields to an explicit override."""
from ws_server import HANDS_FREE_ECHO_DEFAULTS, apply_hands_free_echo_defaults


def test_cycle909_boost_ms_in_defaults():
    assert HANDS_FREE_ECHO_DEFAULTS["VS_VAD_BOOST_MS"] == "2500"


def test_cycle909_boost_ms_applied_and_override_wins():
    env = {}
    assert apply_hands_free_echo_defaults(env)["VS_VAD_BOOST_MS"] == "2500"
    env = {"VS_VAD_BOOST_MS": "1500"}
    applied = apply_hands_free_echo_defaults(env)
    assert env["VS_VAD_BOOST_MS"] == "1500" and "VS_VAD_BOOST_MS" not in applied
''')
print("ok")
