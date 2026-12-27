#!/usr/bin/env bash
# Cycle 855: c855 config (stale 500, boost stop 0.4, start grace, floor 4000, traced) on fresh seeds: lane offsets 300/320/340/360 instead of the c842 set 150-210.
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
N=${N:-12}
lane() {
  for i in $(seq 1 $N); do
    off=$(( ($2 + i) * 10 ))
    env -u OMP_WAIT_POLICY -u VS_VAD_BOOST_CONF -u VS_VAD_BOOST_OFF -u VS_VAD_BOOST_MS VS_VAD_TRACE=1 VS_ACOUSTIC_DT_TRACE=1 VS_ACOUSTIC_VAD_STALE_DT_MS=500 VS_VAD_BOOST_STOP_SECS=0.4 VS_VAD_BOOST_START_GRACE=1 VS_ACOUSTIC_VAD_MIN_DT_RMS=4000 VS_PROBE_CASES=handoff_wifi_to_3g_8k VS_PROBE_SEED_OFFSET=$off VS_WHISPER_LOOP_PROFILE=shared_box VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c855_$1_r$i.json timeout 300 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle855_lane$1_r$i.out 2>&1
    echo "lane$1 r$i off=$off exit=$? load1=$(cut -d' ' -f1 /proc/loadavg)"
  done
}
lane A 300 & PA=$!
sleep 2; lane B 320 & PB=$!
sleep 2; lane C 340 & PC=$!
sleep 2; lane D 360 & PD=$!
wait $PA $PB $PC $PD
echo DONE
