#!/usr/bin/env bash
# Cycle 845: order-swapped (ON first, then OFF) sequential control of the c842 post-barge-in VAD window on the c843 fresh seeds (never concurrent; c843 runs were load-confounded).
# Lanes A-C wifi->3G, lane D 3G->wifi (non-3G-onset lane). TAG=on (window on) or TAG=off (control, same seeds).
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
N=${N:-12}
TAG=${TAG:-on}
if [ "$TAG" = on ]; then BOOST="VS_VAD_BOOST_CONF=0.55 VS_VAD_BOOST_MS=1500"; else BOOST="VS_VAD_BOOST_OFF=1"; fi
lane() {
  for i in $(seq 1 $N); do
    off=$(( ($2 + i) * 10 ))
    env -u OMP_WAIT_POLICY $BOOST VS_VAD_TRACE=1 VS_PROBE_CASES=$3 VS_PROBE_SEED_OFFSET=$off VS_WHISPER_LOOP_PROFILE=shared_box VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c845${TAG}_$1_r$i.json timeout 300 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle845${TAG}_lane$1_r$i.out 2>&1
    echo "lane$1 r$i off=$off exit=$? load1=$(cut -d' ' -f1 /proc/loadavg)"
  done
}
lane A 1000 handoff_wifi_to_3g_8k & PA=$!
sleep 2; lane B 1020 handoff_wifi_to_3g_8k & PB=$!
sleep 2; lane C 1040 handoff_wifi_to_3g_8k & PC=$!
sleep 2; lane D 1060 handoff_3g_to_wifi_8k & PD=$!
wait $PA $PB $PC $PD
echo DONE
