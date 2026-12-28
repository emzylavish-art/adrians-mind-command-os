#!/usr/bin/env bash
# Cycle 918: 4-lane contention paired A/B shared_box whisper threads 2 (off) vs VS_WHISPER_THREADS=4 (th4), fresh seeds 23010-23030 + 23610-23630
# Arm off = VS_TURN_GRACE_MS unset; arm g0 = VS_TURN_GRACE_MS=0. Lanes A/B share offsets 2100+, C/D share 2160+, run concurrently so load is paired.
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
N=${N:-3}
lane() { # name base_off arm
  for i in $(seq 1 $N); do
    off=$(( ($2 + i) * 10 ))
    if [ "$3" = th4 ]; then G="VS_WHISPER_THREADS=4"; else G=""; fi
    env -u OMP_WAIT_POLICY -u VS_LLM_FIRST_CLAUSE_WORDS -u VS_LLM_STREAM_CLAUSES -u VS_VAD_BOOST_CONF -u VS_VAD_BOOST_OFF -u VS_VAD_BOOST_MS -u VS_TURN_GRACE_MS -u VS_WHISPER_CHUNK -u VS_WHISPER_THREADS VS_EC_LAG_TRACE=1 VS_ACOUSTIC_DROP_ECHO_TURN=1 VS_ACOUSTIC_VAD_EMPTY_DT_RESTART_MS=300 VS_VAD_BOOST_START_FRAMES=4 VS_VAD_BOOST_SMOOTH_START=0.5 VS_VAD_TRACE=1 VS_ACOUSTIC_DT_TRACE=1 VS_TTS_TEXT_TRACE=1 $G VS_PROBE_CASES=handoff_wifi_to_3g_8k,handoff_3g_to_wifi_8k,ambient_bursts_reverb_16k VS_PROBE_SEED_OFFSET=$off VS_WHISPER_LOOP_PROFILE=shared_box VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c918_$1_$3_r$i.json timeout 600 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle918_lane$1_$3_r$i.out 2>&1
    echo "lane$1 $3 r$i off=$off exit=$? load1=$(cut -d' ' -f1 /proc/loadavg)"
  done
}
lane A 2300 off & PA=$!
sleep 1; lane B 2300 th4 & PB=$!
sleep 1; lane C 2360 off & PC=$!
sleep 1; lane D 2360 th4 & PD=$!
wait $PA $PB $PC $PD
echo DONE
