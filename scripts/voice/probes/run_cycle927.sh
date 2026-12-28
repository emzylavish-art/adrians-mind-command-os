#!/usr/bin/env bash
# Cycle 927: 4-lane fresh-seed paired A/B: spec (SPEC_MS=120 PROMOTE=1) vs spec + VS_WHISPER_SPEC_TAIL_MIN_VOICED_MS=60 (c927 turn-end remainder rule), offsets 3000+/3060+
# Arm off = VS_TURN_GRACE_MS unset; arm g0 = VS_TURN_GRACE_MS=0. Lanes A/B share offsets 2100+, C/D share 2160+, run concurrently so load is paired.
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
N=${N:-3}
lane() { # name base_off arm
  for i in $(seq 1 $N); do
    off=$(( ($2 + i) * 10 ))
    if [ "$3" = tmv ]; then G="VS_WHISPER_SPEC_MS=120 VS_WHISPER_SPEC_PROMOTE=1 VS_WHISPER_SPEC_TAIL_MIN_VOICED_MS=60"; else G="VS_WHISPER_SPEC_MS=120 VS_WHISPER_SPEC_PROMOTE=1"; fi
    env -u OMP_WAIT_POLICY -u VS_LLM_FIRST_CLAUSE_WORDS -u VS_LLM_STREAM_CLAUSES -u VS_VAD_BOOST_CONF -u VS_VAD_BOOST_OFF -u VS_VAD_BOOST_MS -u VS_TURN_GRACE_MS -u VS_WHISPER_CHUNK -u VS_WHISPER_THREADS -u VS_WHISPER_SPEC_MS -u VS_WHISPER_SPEC_PROMOTE -u VS_WHISPER_PREFIX -u VS_WHISPER_SPEC_PROMOTE_SPECONLY -u VS_WHISPER_SPEC_TAIL_MIN_VOICED_MS VS_EC_LAG_TRACE=1 VS_ACOUSTIC_DROP_ECHO_TURN=1 VS_ACOUSTIC_VAD_EMPTY_DT_RESTART_MS=300 VS_VAD_BOOST_START_FRAMES=4 VS_VAD_BOOST_SMOOTH_START=0.5 VS_VAD_TRACE=1 VS_ACOUSTIC_DT_TRACE=1 VS_TTS_TEXT_TRACE=1 $G VS_PROBE_CASES=handoff_wifi_to_3g_8k,handoff_3g_to_wifi_8k,ambient_bursts_reverb_16k VS_PROBE_SEED_OFFSET=$off VS_WHISPER_LOOP_PROFILE=shared_box VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c927_$1_$3_r$i.json timeout 600 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle927_lane$1_$3_r$i.out 2>&1
    echo "lane$1 $3 r$i off=$off exit=$? load1=$(cut -d' ' -f1 /proc/loadavg)"
  done
}
lane A 3000 spec & PA=$!
sleep 1; lane B 3000 tmv & PB=$!
sleep 1; lane C 3060 spec & PC=$!
sleep 1; lane D 3060 tmv & PD=$!
wait $PA $PB $PC $PD
echo DONE
