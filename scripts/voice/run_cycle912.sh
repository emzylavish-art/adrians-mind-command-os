#!/usr/bin/env bash
# Cycle 912: mixed profiles (handoff_wifi_to_3g_8k, handoff_3g_to_wifi_8k, ambient_bursts_reverb_16k) with c909 defaults + VS_TURN_GRACE_MS=0, 4 lanes x N=3, offsets 2000-2060
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
N=${N:-3}
lane() {
  for i in $(seq 1 $N); do
    off=$(( ($2 + i) * 10 ))
    env -u OMP_WAIT_POLICY -u VS_LLM_FIRST_CLAUSE_WORDS -u VS_LLM_STREAM_CLAUSES -u VS_VAD_BOOST_CONF -u VS_VAD_BOOST_OFF -u VS_VAD_BOOST_MS VS_EC_LAG_TRACE=1 VS_ACOUSTIC_DROP_ECHO_TURN=1 VS_ACOUSTIC_VAD_EMPTY_DT_RESTART_MS=300 VS_VAD_BOOST_START_FRAMES=4 VS_VAD_BOOST_SMOOTH_START=0.5 VS_VAD_TRACE=1 VS_ACOUSTIC_DT_TRACE=1 VS_TTS_TEXT_TRACE=1 VS_TURN_GRACE_MS=0 VS_PROBE_CASES=handoff_wifi_to_3g_8k,handoff_3g_to_wifi_8k,ambient_bursts_reverb_16k VS_PROBE_SEED_OFFSET=$off VS_WHISPER_LOOP_PROFILE=shared_box VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c912_$1_r$i.json timeout 600 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle912_lane$1_r$i.out 2>&1
    echo "lane$1 r$i off=$off exit=$? load1=$(cut -d' ' -f1 /proc/loadavg)"
  done
}
lane A 2000 & PA=$!
sleep 2; lane B 2020 & PB=$!
sleep 2; lane C 2040 & PC=$!
sleep 2; lane D 2060 & PD=$!
wait $PA $PB $PC $PD
echo DONE
