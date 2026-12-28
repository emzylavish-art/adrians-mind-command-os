#!/usr/bin/env bash
# Cycle 885: c882 config (c875 seeds, both echo opt-ins + START_FRAMES=4 SMOOTH_START=0.5) + VS_LLM_FIRST_CLAUSE_WORDS=3 (paired vs c882) + VS_EC_LAG_TRACE=1 (c884: capture the next lag_tracks_handoff wrong lock)
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
N=${N:-12}
lane() {
  for i in $(seq 1 $N); do
    off=$(( ($2 + i) * 10 ))
    env -u OMP_WAIT_POLICY -u VS_VAD_BOOST_CONF -u VS_VAD_BOOST_OFF -u VS_VAD_BOOST_MS VS_LLM_FIRST_CLAUSE_WORDS=3 VS_EC_LAG_TRACE=1 VS_ACOUSTIC_DROP_ECHO_TURN=1 VS_ACOUSTIC_VAD_EMPTY_DT_RESTART_MS=300 VS_VAD_BOOST_START_FRAMES=4 VS_VAD_BOOST_SMOOTH_START=0.5 VS_VAD_TRACE=1 VS_ACOUSTIC_DT_TRACE=1 VS_TTS_TEXT_TRACE=1 VS_PROBE_CASES=handoff_wifi_to_3g_8k VS_PROBE_SEED_OFFSET=$off VS_WHISPER_LOOP_PROFILE=shared_box VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c885_$1_r$i.json timeout 300 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle885_lane$1_r$i.out 2>&1
    echo "lane$1 r$i off=$off exit=$? load1=$(cut -d' ' -f1 /proc/loadavg)"
  done
}
lane A 1500 & PA=$!
sleep 2; lane B 1520 & PB=$!
sleep 2; lane C 1540 & PC=$!
sleep 2; lane D 1560 & PD=$!
wait $PA $PB $PC $PD
echo DONE
