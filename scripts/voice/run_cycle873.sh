#!/usr/bin/env bash
# Cycle 873: rerun the known echo seeds (c867 D r7 off=11670, c870 C r4 off=12440, c871 C r1 off=13410) with both
# echo opt-ins (on) vs neither (off), 4 lanes in parallel to keep the c870-c872 4-lane CPU load.
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
run() {  # $1 tag $2 off $3 on|off
  extra=""
  [ "$3" = on ] && extra="VS_ACOUSTIC_DROP_ECHO_TURN=1 VS_ACOUSTIC_VAD_EMPTY_DT_RESTART_MS=300"
  env -u OMP_WAIT_POLICY -u VS_VAD_BOOST_CONF -u VS_VAD_BOOST_OFF -u VS_VAD_BOOST_MS $extra VS_VAD_TRACE=1 VS_ACOUSTIC_DT_TRACE=1 VS_TTS_TEXT_TRACE=1 VS_PROBE_CASES=handoff_wifi_to_3g_8k VS_PROBE_SEED_OFFSET=$2 VS_WHISPER_LOOP_PROFILE=shared_box VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c873_$1.json timeout 300 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle873_$1.out 2>&1
  echo "$1 off=$2 mode=$3 exit=$? load1=$(cut -d' ' -f1 /proc/loadavg)"
}
lane() { for k in 1 2 3; do run lane$1_s$2_on_r$k $2 on; done; for k in 1 2; do run lane$1_s$2_off_r$k $2 off; done; }
lane A 11670 & PA=$!
sleep 2; lane B 12440 & PB=$!
sleep 2; lane C 13410 & PC=$!
sleep 2; (for k in 4 5 6 7 8; do run laneD_s12440_on_r$k 12440 on; done) & PD=$!
wait $PA $PB $PC $PD
echo DONE
