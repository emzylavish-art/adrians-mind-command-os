#!/usr/bin/env bash
# Cycle 847: try to reproduce the c846 b2 miss on seed 1746 (offset 1590) under 4-lane load, with VS_ACOUSTIC_DT_TRACE=1 span summaries.
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
N=${N:-6}
lane() {
  for i in $(seq 1 $N); do
    env -u OMP_WAIT_POLICY VS_ACOUSTIC_DT_TRACE=1 VS_VAD_TRACE=1 VS_PROBE_CASES=handoff_wifi_to_3g_8k VS_PROBE_SEED_OFFSET=1590 VS_WHISPER_LOOP_PROFILE=shared_box VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c847_$1_r$i.json timeout 300 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle847_lane$1_r$i.out 2>&1
    echo "lane$1 r$i exit=$? load1=$(cut -d' ' -f1 /proc/loadavg)"
  done
}
lane A & PA=$!; sleep 2; lane B & PB=$!; sleep 2; lane C & PC=$!; sleep 2; lane D & PD=$!
wait $PA $PB $PC $PD
echo DONE
