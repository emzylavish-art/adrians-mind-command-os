#!/usr/bin/env bash
# Cycle 931: turn-3 "Americans" (word-final s) retention by transcript source (spec_used True/False), per cycle and arm.
cd "$(dirname "$0")/../../docs/voice/probe-runs"
for c in ${@:-929 930 931}; do for a in spec rmv; do f=$(ls cycle"$c"_lane[AB]_"$a"_r*.out); for u in True False; do
  n=$(cat $f | grep "VS-STT turn" | grep -i fellow | grep -c "spec_used=$u"); s=$(cat $f | grep "VS-STT turn" | grep -i fellow | grep "spec_used=$u" | grep -ci americans)
  echo "c$c $a spec_used=$u n=$n Americans=$s"; done; done; done
