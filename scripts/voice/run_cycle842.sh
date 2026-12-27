#!/usr/bin/env bash
# Cycle 842: replay the c841 seeds with opt-in post-barge-in VAD window (0.55 for 1.5 s after dt_fast), trace on.
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
N=${N:-12}
lane() {
  for i in $(seq 1 $N); do
    off=$(( ($2 + i) * 10 ))
    env -u OMP_WAIT_POLICY VS_VAD_TRACE=1 VS_VAD_BOOST_CONF=0.55 VS_VAD_BOOST_MS=1500 VS_PROBE_CASES=handoff_wifi_to_3g_8k VS_PROBE_SEED_OFFSET=$off VS_WHISPER_LOOP_PROFILE=shared_box VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c842_$1_r$i.json timeout 300 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle842_w2g4_lane$1_r$i.out 2>&1
    echo "lane$1 r$i off=$off exit=$? load1=$(cut -d' ' -f1 /proc/loadavg)"
  done
}
lane A 150 & PA=$!
sleep 2; lane B 170 & PB=$!
sleep 2; lane C 190 & PC=$!
sleep 2; lane D 210 & PD=$!
wait $PA $PB $PC $PD
echo DONE
