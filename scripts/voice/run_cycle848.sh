#!/usr/bin/env bash
# Cycle 848: measure the strong-frame margin at barge-in onset. dt_fast is disabled (VS_ACOUSTIC_FAST_DT_FRAMES=99) so the
# speaking span is not cut at the 3rd strong frame; the dt_span trace then counts every strong frame until the VAD barge-in cuts.
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
N=${N:-3}
lane() {
  for i in $(seq 1 $N); do
    off=$(( ($2 + i) * 10 ))
    env -u OMP_WAIT_POLICY VS_ACOUSTIC_FAST_DT_FRAMES=99 VS_ACOUSTIC_DT_TRACE=1 VS_PROBE_CASES=handoff_wifi_to_3g_8k VS_PROBE_SEED_OFFSET=$off VS_WHISPER_LOOP_PROFILE=shared_box VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c848_$1_r$i.json timeout 300 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle848_lane$1_r$i.out 2>&1
    echo "lane$1 r$i off=$off exit=$? load1=$(cut -d' ' -f1 /proc/loadavg)"
  done
}
lane A 150 & PA=$!; sleep 2; lane B 170 & PB=$!; sleep 2; lane C 190 & PC=$!; sleep 2; lane D 155 & PD=$!
wait $PA $PB $PC $PD
echo DONE
