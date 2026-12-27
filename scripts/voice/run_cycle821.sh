#!/usr/bin/env bash
# Cycle 821: handoff_ambient under CPU contention, default threads vs capped (whisper 2, llm 2, tts 2), stage log on.
set -u
cd /workspace/voice-stream
D=docs/voice/probe-runs
PY=server/pipecat/.venv/bin/python
rm -f /tmp/c821_stop /tmp/c821_load.out
( while [ ! -f /tmp/c821_stop ]; do VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c821_load.json timeout 400 $PY scripts/voice/probes/pipecat_ws_multiturn_3g_acoustic_bargein_probe.py >> /tmp/c821_load.out 2>&1; done ) &
LOAD=$!
sleep 5
for i in 1 2 3 4; do
  for arm in default capped; do
    if [ $arm = capped ]; then CAP="VS_WHISPER_THREADS=2 VS_LLM_THREADS=2 VS_TTS_THREADS=2"; else CAP=""; fi
    env $CAP VS_STAGE_LOG=1 VS_PROBE_WHISPER_MODEL=base.en VS_PROBE_OUT=/tmp/c821_${arm}_r${i}.json timeout 400 $PY scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py > $D/cycle821_handoff_ambient_loaded_${arm}_r${i}.out 2>&1
    echo "$arm r$i exit=$? load1=$(cut -d' ' -f1 /proc/loadavg)"
  done
done
touch /tmp/c821_stop
wait $LOAD
echo DONE
