#!/usr/bin/env bash
# Cycle 820: plain base.en handoff_ambient x6 under CPU contention (a second probe, multiturn_3g, looping alongside).
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
( while [ ! -f /tmp/c820_stop ]; do VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c820_load.json timeout 400 $PY scripts/voice/probes/pipecat_ws_multiturn_3g_acoustic_bargein_probe.py >> /tmp/c820_load.out 2>&1; done ) &
LOAD=$!
rm -f /tmp/c820_stop
sleep 5
for i in 1 2 3 4 5 6; do
  VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c820_r${i}.json timeout 400 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle820_handoff_ambient_base.en_plain_loaded_r${i}.out 2>&1
  echo "r$i exit=$? load1=$(cut -d' ' -f1 /proc/loadavg)"
done
touch /tmp/c820_stop
wait $LOAD
echo DONE
