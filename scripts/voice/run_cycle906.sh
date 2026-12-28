#!/usr/bin/env bash
# Cycle 906: 4-run smoke, seed 16310, VAD trace now logs per-window zero-fill share (zf) on start_abort; opt-in off
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
N=${N:-1}
lane() {
  for i in $(seq 1 $N); do
    off=16310
    env -u OMP_WAIT_POLICY -u VS_LLM_FIRST_CLAUSE_WORDS -u VS_LLM_STREAM_CLAUSES -u VS_VAD_BOOST_CONF -u VS_VAD_BOOST_OFF -u VS_VAD_BOOST_MS VS_EC_LAG_TRACE=1 VS_ACOUSTIC_DROP_ECHO_TURN=1 VS_ACOUSTIC_VAD_EMPTY_DT_RESTART_MS=300 VS_VAD_BOOST_START_FRAMES=4 VS_VAD_BOOST_SMOOTH_START=0.5 VS_VAD_TRACE=1 VS_ACOUSTIC_DT_TRACE=1 VS_TTS_TEXT_TRACE=1 VS_PROBE_CASES=handoff_wifi_to_3g_8k VS_PROBE_SEED_OFFSET=$off VS_WHISPER_LOOP_PROFILE=shared_box VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c906_$1_r$i.json timeout 300 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle906_lane$1_r$i.out 2>&1
    echo "lane$1 r$i off=$off exit=$? load1=$(cut -d' ' -f1 /proc/loadavg)"
  done
}
lane A 1 & PA=$!
sleep 2; lane B 1 & PB=$!
sleep 2; lane C 0 & PC=$!
sleep 2; lane D 0 & PD=$!
wait $PA $PB $PC $PD
echo DONE
