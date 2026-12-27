#!/usr/bin/env bash
# Cycle 815: extend MIN_PREFIX_MS=850 prefix+spec WER sample (runs r3..r6) on multiturn_3g and handoff_ambient.
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
for i in 3 4 5 6; do
  for s in multiturn_3g handoff_ambient; do
    VS_PROBE_WHISPER_MODEL=base.en VS_WHISPER_PREFIX=1 VS_WHISPER_SPEC_MS=120 VS_WHISPER_SPEC_PROMOTE=1 VS_WHISPER_MIN_PREFIX_MS=850 \
      VS_PROBE_OUT=/tmp/c815_${s}_r${i}.json timeout 400 server/pipecat/.venv/bin/python scripts/voice/probes/pipecat_ws_${s}_acoustic_bargein_probe.py > $D/cycle815_${s}_prefix_spec_min850_r${i}.out 2>&1
    echo "$s r$i exit=$?"
  done
done
echo DONE
