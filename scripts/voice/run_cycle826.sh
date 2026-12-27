#!/usr/bin/env bash
# Cycle 826: regression of the word-run gate (two profile-only shared_box lanes, VS-BARGEIN trace on).
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
N=${N:-6}
lane() {
  for i in $(seq 1 $N); do
    env -u OMP_WAIT_POLICY VS_WHISPER_LOOP_PROFILE=shared_box VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c826_$1_r$i.json timeout 400 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle826_wordrun_handoff_ambient_sharedbox_lane$1_r$i.out 2>&1
    echo "lane$1 r$i exit=$? load1=$(cut -d' ' -f1 /proc/loadavg) t=$(date +%T)"
  done
}
lane A & PA=$!
sleep 3
lane B & PB=$!
wait $PA $PB
echo DONE
