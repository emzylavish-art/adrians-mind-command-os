import sys
P="scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py"
T="scripts/voice/probes/test_dry_construct_and_ws_probes.py"
reps={P:[("            and len(post_t3_echo_stt_texts) == 0\n            and lag_ok\n        )","            and len(post_t3_echo_stt_texts) == 0\n            # cycle 901: pass criterion is now the Turn-3 reply lag (c900: agrees with the teardown check on all\n            # 47/47 runs that had a Turn-3 reply, and cannot be flipped by an end-of-playout weak-corr jump).\n            # The teardown check stays reported as lag_tracks_handoff.\n            and lag_t3_ok is True\n        )"),("        \"lag_tracks_handoff_t3\": lag_t3_ok,\n    })","        \"lag_tracks_handoff_t3\": lag_t3_ok,\n        \"lag_pass_criterion\": \"t3_reply\" if handoff_net is not None else None,\n    })")],T:[("    assert res_ha[\"lag_tracks_handoff\"] is False\n    assert res_ha[\"turn1_audio_bytes\"] == 320","    assert res_ha[\"lag_tracks_handoff\"] is False\n    assert res_ha[\"lag_tracks_handoff_t3\"] is False\n    assert res_ha[\"lag_pass_criterion\"] == \"t3_reply\"\n    assert res_ha[\"ok\"] is False\n    assert res_ha[\"turn1_audio_bytes\"] == 320")]}
for f,rs in reps.items():
    s=open(f).read()
    for a,b in rs:
        assert s.count(a)==1,(f,a[:40],s.count(a))
        s=s.replace(a,b)
    open(f,"w").write(s)
print("patched")
