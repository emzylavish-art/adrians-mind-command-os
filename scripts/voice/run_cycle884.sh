#!/usr/bin/env bash
# Cycle 884: lag_tracks_handoff reruns with VS_EC_LAG_TRACE=1. c882 B r6 (off 15260, seed 15416) on lanes A,B; c878 A r11 (off 15110, seed 15266) on lanes C,D. c882 env otherwise.
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
N=${N:-4}
lane() {
  for i in $(seq 1 $N); do
    env -u OMP_WAIT_POLICY -u VS_VAD_BOOST_CONF -u VS_VAD_BOOST_OFF -u VS_VAD_BOOST_MS VS_EC_LAG_TRACE=1 VS_ACOUSTIC_DROP_ECHO_TURN=1 VS_ACOUSTIC_VAD_EMPTY_DT_RESTART_MS=300 VS_VAD_BOOST_START_FRAMES=4 VS_VAD_BOOST_SMOOTH_START=0.5 VS_VAD_TRACE=1 VS_ACOUSTIC_DT_TRACE=1 VS_TTS_TEXT_TRACE=1 VS_PROBE_CASES=handoff_wifi_to_3g_8k VS_PROBE_SEED_OFFSET=$2 VS_WHISPER_LOOP_PROFILE=shared_box VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c884_$1_r$i.json timeout 300 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle884_lane$1_r$i.out 2>&1
    echo "lane$1 r$i off=$2 exit=$?"
  done
}
lane A 15260 & PA=$!
sleep 2; lane B 15260 & PB=$!
sleep 2; lane C 15110 & PC=$!
sleep 2; lane D 15110 & PD=$!
wait $PA $PB $PC $PD
echo DONE
