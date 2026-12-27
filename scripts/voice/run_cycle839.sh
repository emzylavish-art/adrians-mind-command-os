#!/usr/bin/env bash
# Cycle 839: replay the exact c838 4-lane seeds (offsets 6010-9060) with t3 uplink drop-run and send-gap instrumentation.
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
N=${N:-6}
lane() {
  for i in $(seq 1 $N); do
    off=$(( ($2 + i) * 10 ))
    env -u OMP_WAIT_POLICY VS_PROBE_CASES=handoff_wifi_to_3g_8k VS_PROBE_SEED_OFFSET=$off VS_WHISPER_LOOP_PROFILE=shared_box VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c839_$1_r$i.json timeout 300 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle839_w2g4_lane$1_r$i.out 2>&1
    echo "lane$1 r$i off=$off exit=$? load1=$(cut -d' ' -f1 /proc/loadavg)"
  done
}
lane A 600 & PA=$!
sleep 2; lane B 700 & PB=$!
sleep 2; lane C 800 & PC=$!
sleep 2; lane D 900 & PD=$!
wait $PA $PB $PC $PD
echo DONE
