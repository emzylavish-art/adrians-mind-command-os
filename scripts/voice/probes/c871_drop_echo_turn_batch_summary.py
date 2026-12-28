# Cycle 871: summarise the VS_ACOUSTIC_DROP_ECHO_TURN=1 traced batch (ok, v2v, barge-in, echo_turn_dropped events, lost/echo turns).
import glob, json, re, statistics as S, sys
from pathlib import Path
R = Path("/workspace/voice-stream")
cyc = sys.argv[1] if len(sys.argv) > 1 else "871"
v2v, bi, fails, drops, held = [], [], [], [], 0
n = 0
for f in sorted(glob.glob(str(R / f"docs/voice/probe-runs/cycle{cyc}_lane*_r*.out"))):
    tag = re.search(r"lane(\w)_r(\d+)", f).group(0)
    js = None; d = 0
    for line in open(f, encoding="utf-8", errors="replace"):
        if line.startswith('{"profile"'): js = json.loads(line)
        if "echo_turn_dropped" in line: d += 1
        if re.search(r"vad_(stale_|empty_dt_)?suppressed", line): held += 1
    if d: drops.append([tag, d])
    if js is None: fails.append([tag, "no result"]); continue
    n += 1
    for k in ("turn2_v2v_ms", "turn3_v2v_ms"):
        if js.get(k) is not None: v2v.append(js[k])
    for k in ("bargein1_from_speech_onset_ms", "bargein2_from_speech_onset_ms"):
        if js.get(k) is not None: bi.append(js[k])
    if not js.get("ok"):
        fails.append([tag, [k for k, v in js.items() if v is False and k not in ("ambient", "ok")],
                      js.get("post_turn3_echo_stt_texts"), js.get("turn3_extra_stt_texts"), js.get("turn3_stt_text")])
out = {"runs": n, "ok": n - len([x for x in fails if x[1] != "no result"]), "fails": fails,
       "v2v_n": len(v2v), "v2v_p50": round(S.median(v2v), 1), "v2v_max": max(v2v), "v2v_over_1s": sum(x > 1000 for x in v2v),
       "bargein_p50": round(S.median(bi), 1), "bargein_max": max(bi), "held_vad_log_lines": held, "echo_turn_dropped_runs": drops}
print(json.dumps(out, indent=1))
