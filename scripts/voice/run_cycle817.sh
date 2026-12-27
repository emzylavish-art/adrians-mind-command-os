#!/usr/bin/env bash
# Cycle 817: reproduce plain base.en handoff_ambient failures (handoff_wifi_to_3g_8k) with STT input dumps.
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
for i in 1 2 3 4 5 6; do
  rm -rf /tmp/c817_dump_r${i}
  VS_PROBE_WHISPER_MODEL=base.en VS_WHISPER_DUMP_DIR=/tmp/c817_dump_r${i} VS_PROBE_OUT=/tmp/c817_r${i}.json timeout 400 server/pipecat/.venv/bin/python scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle817_handoff_ambient_base.en_plain_dump_r${i}.out 2>&1
  echo "r$i exit=$?"
done
echo DONE
