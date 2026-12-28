#!/usr/bin/env bash
# Cycle 870: 4-lane handoff batch with VS_WHISPER_DUMP_DIR so echo STT turns get per-segment confidence (echo by construction via post_turn3_echo/extra texts)
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
N=${N:-8}
lane() {
  for i in $(seq 1 $N); do
    off=$(( ($2 + i) * 10 ))
    env -u OMP_WAIT_POLICY -u VS_VAD_BOOST_CONF -u VS_VAD_BOOST_OFF -u VS_VAD_BOOST_MS VS_WHISPER_DUMP_DIR=stt-dumps/c870_lane$1_r$i VS_TTS_TEXT_TRACE=1 VS_PROBE_CASES=handoff_wifi_to_3g_8k VS_PROBE_SEED_OFFSET=$off VS_WHISPER_LOOP_PROFILE=shared_box VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c870_$1_r$i.json timeout 300 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle870_lane$1_r$i.out 2>&1
    echo "lane$1 r$i off=$off exit=$? load1=$(cut -d' ' -f1 /proc/loadavg)"
  done
}
lane A 1200 & PA=$!
sleep 2; lane B 1220 & PB=$!
sleep 2; lane C 1240 & PC=$!
sleep 2; lane D 1260 & PD=$!
wait $PA $PB $PC $PD
echo DONE
