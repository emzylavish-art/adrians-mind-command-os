#!/usr/bin/env bash
# Cycle 923b: spec arm rerun after spec segment lead-trim fix
# Cycle 923: single pipeline (no lane contention, default loop profile, whisper threads default) true speech-end->first-audio
# 4g_louder_reverb acoustic barge-in probe (deterministic seed), base.en, hands-free defaults (spec tail on since c922)
# vs explicit VS_WHISPER_SPEC_MS=0 (spec off). Alternating, sequential, N runs per arm.
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
N=${N:-4}
for i in $(seq 1 $N); do
  for arm in spec; do
    if [ "$arm" = off ]; then G="VS_WHISPER_SPEC_MS=0"; else G=""; fi
    env -u VS_WHISPER_LOOP_PROFILE -u VS_WHISPER_THREADS -u VS_LLM_THREADS -u VS_TTS_THREADS -u VS_WHISPER_SPEC_MS -u VS_WHISPER_PREFIX -u OMP_WAIT_POLICY $G VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en timeout 600 $PY scripts/voice/probes/pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py > $D/cycle923b_${arm}_r$i.out 2>&1
    echo "$arm r$i exit=$? load1=$(cut -d' ' -f1 /proc/loadavg)"
  done
done
echo DONE
