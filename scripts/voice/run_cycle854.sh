#!/usr/bin/env bash
# Cycle 853: c854 config + post-barge-in start grace (VS_VAD_BOOST_START_GRACE=1 VS_ACOUSTIC_VAD_MIN_DT_RMS=4000), traced (VS_ACOUSTIC_DT_TRACE=1 VS_ACOUSTIC_VAD_STALE_DT_MS=500 VS_VAD_BOOST_STOP_SECS=0.4 VS_VAD_BOOST_START_GRACE=1 span+quiet summaries) regression of the default-on post-barge-in VAD window (no VS_VAD_BOOST_* env set) on the original c841/c842 seeds.
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
N=${N:-12}
lane() {
  for i in $(seq 1 $N); do
    off=$(( ($2 + i) * 10 ))
    env -u OMP_WAIT_POLICY -u VS_VAD_BOOST_CONF -u VS_VAD_BOOST_OFF -u VS_VAD_BOOST_MS VS_VAD_TRACE=1 VS_ACOUSTIC_DT_TRACE=1 VS_ACOUSTIC_VAD_STALE_DT_MS=500 VS_VAD_BOOST_STOP_SECS=0.4 VS_VAD_BOOST_START_GRACE=1 VS_ACOUSTIC_VAD_MIN_DT_RMS=4000 VS_PROBE_CASES=handoff_wifi_to_3g_8k VS_PROBE_SEED_OFFSET=$off VS_WHISPER_LOOP_PROFILE=shared_box VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c854_$1_r$i.json timeout 300 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle854_lane$1_r$i.out 2>&1
    echo "lane$1 r$i off=$off exit=$? load1=$(cut -d' ' -f1 /proc/loadavg)"
  done
}
lane A 150 & PA=$!
sleep 2; lane B 170 & PB=$!
sleep 2; lane C 190 & PC=$!
sleep 2; lane D 210 & PD=$!
wait $PA $PB $PC $PD
echo DONE
