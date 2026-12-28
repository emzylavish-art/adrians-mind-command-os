#!/usr/bin/env bash
# Cycle 933: 2-lane paired spec pad A/B (pad80, pad120) fresh-seed paired A/B: spec (SPEC_MS=120 PROMOTE=1) vs spec + TAIL_MIN_VOICED_MS=60 + VS_WHISPER_SPEC_RESUME_MIN_MS=60 (c928 resumed-hold), offsets 3100+/3160+
# Arm off = VS_TURN_GRACE_MS unset; arm g0 = VS_TURN_GRACE_MS=0. Lanes A/B share offsets 2100+, C/D share 2160+, run concurrently so load is paired.
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
N=${N:-3}
lane() { # name base_off arm
  for i in $(seq 1 $N); do
    off=$(( ($2 + i) * 10 ))
    G="VS_WHISPER_SPEC_MS=120 VS_WHISPER_SPEC_PROMOTE=1 VS_WHISPER_SPEC_TAIL_MIN_VOICED_MS=60 VS_WHISPER_SPEC_RESUME_MIN_MS=60"; case "$3" in pad200) G="$G VS_WHISPER_SPEC_PAD_MS=200";; pad300) G="$G VS_WHISPER_SPEC_PAD_MS=300";; pad80) G="$G VS_WHISPER_SPEC_PAD_MS=80";; pad120) G="$G VS_WHISPER_SPEC_PAD_MS=120";; esac
    env -u OMP_WAIT_POLICY -u VS_LLM_FIRST_CLAUSE_WORDS -u VS_LLM_STREAM_CLAUSES -u VS_VAD_BOOST_CONF -u VS_VAD_BOOST_OFF -u VS_VAD_BOOST_MS -u VS_TURN_GRACE_MS -u VS_WHISPER_CHUNK -u VS_WHISPER_THREADS -u VS_WHISPER_SPEC_MS -u VS_WHISPER_SPEC_PROMOTE -u VS_WHISPER_PREFIX -u VS_WHISPER_SPEC_PROMOTE_SPECONLY -u VS_WHISPER_SPEC_TAIL_MIN_VOICED_MS -u VS_WHISPER_SPEC_RESUME_MIN_MS -u VS_WHISPER_SPEC_PAD_MS VS_EC_LAG_TRACE=1 VS_ACOUSTIC_DROP_ECHO_TURN=1 VS_ACOUSTIC_VAD_EMPTY_DT_RESTART_MS=300 VS_VAD_BOOST_START_FRAMES=4 VS_VAD_BOOST_SMOOTH_START=0.5 VS_VAD_TRACE=1 VS_ACOUSTIC_DT_TRACE=1 VS_TTS_TEXT_TRACE=1 $G VS_PROBE_CASES=handoff_wifi_to_3g_8k,handoff_3g_to_wifi_8k,ambient_bursts_reverb_16k VS_PROBE_SEED_OFFSET=$off VS_WHISPER_LOOP_PROFILE=shared_box VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c933_$1_$3_r$i.json timeout 600 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle933_lane$1_$3_r$i.out 2>&1
    echo "lane$1 $3 r$i off=$off exit=$? load1=$(cut -d' ' -f1 /proc/loadavg)"
  done
}
# c933: two sequential 2-lane rounds (lower load than c932's 3 lanes), each paired on fresh offsets
lane A 3600 rmv & PA=$!
sleep 1; lane B 3600 pad80 & PB=$!
wait $PA $PB
lane C 3700 rmv & PC=$!
sleep 1; lane D 3700 pad120 & PD=$!
wait $PC $PD
echo DONE
