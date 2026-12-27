#!/usr/bin/env bash
# Cycle 836: wifi->3G handoff case alone, varied seeds, 3 lanes, to capture dt_peak at a VAD echo-leak emit.
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
N=${N:-8}
lane() {
  for i in $(seq 1 $N); do
    off=$(( ($2 + i) * 10 ))
    env -u OMP_WAIT_POLICY VS_PROBE_CASES=handoff_wifi_to_3g_8k VS_PROBE_SEED_OFFSET=$off VS_WHISPER_LOOP_PROFILE=shared_box VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c836_$1_r$i.json timeout 300 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle836_w2g_lane$1_r$i.out 2>&1
    echo "lane$1 r$i off=$off exit=$? t=$(date +%T)"
  done
}
lane A 0 & PA=$!
sleep 3
lane B 100 & PB=$!
wait $PA $PB
echo DONE
