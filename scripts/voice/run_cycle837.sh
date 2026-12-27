#!/usr/bin/env bash
# Cycle 837: wifi->3G handoff case alone under heavier load: 4 concurrent lanes, fresh seeds, to recreate c833/c834 load and capture dt_peak at a VAD echo-leak emit.
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
N=${N:-6}
lane() {
  for i in $(seq 1 $N); do
    off=$(( ($2 + i) * 10 ))
    env -u OMP_WAIT_POLICY VS_PROBE_CASES=handoff_wifi_to_3g_8k VS_PROBE_SEED_OFFSET=$off VS_WHISPER_LOOP_PROFILE=shared_box VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c837_$1_r$i.json timeout 300 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle837_w2g4_lane$1_r$i.out 2>&1
    echo "lane$1 r$i off=$off exit=$? load1=$(cut -d' ' -f1 /proc/loadavg)"
  done
}
lane A 200 & PA=$!
sleep 2; lane B 300 & PB=$!
sleep 2; lane C 400 & PC=$!
sleep 2; lane D 500 & PD=$!
wait $PA $PB $PC $PD
echo DONE
