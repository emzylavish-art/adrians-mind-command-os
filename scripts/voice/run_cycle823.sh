#!/usr/bin/env bash
# Cycle 823: rerun with the llm_lock stage mark to split lock wait from llama.cpp eval.
# Cycle 823: two handoff_ambient pipelines side by side, both with VS_WHISPER_LOOP_PROFILE=shared_box (threads 2/2/2), stage log on.
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
N=${N:-6}
lane() {
  for i in $(seq 1 $N); do
    VS_WHISPER_LOOP_PROFILE=shared_box VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c823_$1_r$i.json timeout 400 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle823_handoff_ambient_sharedbox_lane$1_r$i.out 2>&1
    echo "lane$1 r$i exit=$? load1=$(cut -d' ' -f1 /proc/loadavg) t=$(date +%T)"
  done
}
lane A & PA=$!
sleep 3
lane B & PB=$!
wait $PA $PB
echo DONE
