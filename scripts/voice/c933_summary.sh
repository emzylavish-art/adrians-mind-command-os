#!/usr/bin/env bash
# Cycle 933: per-pair summary (rmv vs pad80 on lanes A/B, rmv vs pad120 on lanes C/D)
cd "$(dirname "$0")/../.."
D=docs/voice/probe-runs; PY=server/pipecat/.venv/bin/python
$PY scripts/voice/c925_stage_extract.py "A_rmv=$D/cycle933_laneA_rmv_r*.out" "B_pad80=$D/cycle933_laneB_pad80_r*.out" "C_rmv=$D/cycle933_laneC_rmv_r*.out" "D_pad120=$D/cycle933_laneD_pad120_r*.out"
for l in A_rmv B_pad80 C_rmv D_pad120; do f=$(ls $D/cycle933_lane"${l%%_*}"_"${l#*_}"_r*.out)
  n=$(cat $f | grep "VS-STT turn" | grep -i fellow | grep -c "spec_used=True"); s=$(cat $f | grep "VS-STT turn" | grep -i fellow | grep "spec_used=True" | grep -ci americans)
  n2=$(cat $f | grep "VS-STT turn" | grep -i "weather" | wc -l); w2=$(cat $f | grep "VS-STT turn" | grep -ci "the weather like in lagos")
  echo "$l t3 spec-sourced Americans=$s/$n | t2 exact-ish 'the weather like in lagos' $w2/$n2"
done
$PY - <<'EOF'
import json,glob
for l,a in (("A","rmv"),("B","pad80"),("C","rmv"),("D","pad120")):
    ok=tot=fb=0
    for f in glob.glob(f"/tmp/c933_{l}_{a}_r*.json"):
        d=json.load(open(f)); rs=d.get("cases",d) if isinstance(d,dict) else d
        for r in rs:
            if isinstance(r,dict) and "ok" in r: tot+=1; ok+=bool(r["ok"]); fb+=r.get("post_turn3_false_bargeins") or 0
    print(f"{l}_{a} ok {ok}/{tot} falseBI {fb}")
EOF
