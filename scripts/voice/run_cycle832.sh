#!/usr/bin/env bash
# Cycle 832: two-lane regression with STT compute type float32 (deterministic per cycle 831).
# (incl. empty / looping decodes) is saved as float32 16 kHz .npy + index.jsonl for offline replay.
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
N=${N:-6}
lane() {
  for i in $(seq 1 $N); do
    DD=stt-dumps/c832_lane$1_r$i
    env -u OMP_WAIT_POLICY VS_WHISPER_COMPUTE_TYPE=float32 VS_WHISPER_DUMP_DIR=$DD VS_WHISPER_LOOP_PROFILE=shared_box VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c832_$1_r$i.json timeout 400 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle832_f32_handoff_ambient_sharedbox_lane$1_r$i.out 2>&1
    echo "lane$1 r$i exit=$? load1=$(cut -d' ' -f1 /proc/loadavg) t=$(date +%T)"
  done
}
lane A & PA=$!
sleep 3
lane B & PB=$!
wait $PA $PB
echo DONE
