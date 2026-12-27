#!/usr/bin/env bash
# Cycle 816: plain base.en runs r3..r6 on multiturn_3g and handoff_ambient (match the 850 ms arm at n=36).
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
for i in 3 4 5 6; do
  for s in multiturn_3g handoff_ambient; do
    VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c816_${s}_r${i}.json timeout 400 server/pipecat/.venv/bin/python scripts/voice/probes/pipecat_ws_${s}_acoustic_bargein_probe.py > $D/cycle816_${s}_base.en_plain_r${i}.out 2>&1
    echo "$s r$i exit=$?"
  done
done
echo DONE
