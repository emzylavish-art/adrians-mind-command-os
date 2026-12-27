"""Cycle 846: summarize default-on regression probe JSONs (ok runs, v2v, barge-in, lost turn 3, false barge-ins, fail texts)."""
import json, glob, sys
for tag in sys.argv[1:]:
    v2v, bi, ok, runs, lost, fb, fails = [], [], 0, 0, 0, 0, []
    for f in sorted(glob.glob(f"/tmp/c846{tag}_*_r*.json")):
        d = json.load(open(f)); runs += 1; ok += bool(d.get("all_ok"))
        for c in d.get("cases", []):
            for k in ("turn2_v2v_ms", "turn3_v2v_ms"):
                if isinstance(c.get(k), (int, float)): v2v.append(c[k])
            for k in ("bargein1_from_speech_onset_ms", "bargein2_from_speech_onset_ms"):
                if isinstance(c.get(k), (int, float)): bi.append(c[k])
            if not c.get("turn3_stt_text"): lost += 1
            fb += int(c.get("post_turn3_false_bargeins") or 0)
            if not c.get("ok"): fails.append((f.split("/")[-1], c.get("turn3_stt_text"), c.get("fail_reason") or c.get("error")))
    q = lambda a, p: round(sorted(a)[min(len(a)-1, int(p*len(a)))], 1) if a else None
    print(f"{tag}: runs {ok}/{runs} ok; v2v n={len(v2v)} p50={q(v2v,.5)} p90={q(v2v,.9)} max={round(max(v2v),1) if v2v else None} over1s={sum(x>1000 for x in v2v)}; bargein p50={q(bi,.5)} max={round(max(bi),1) if bi else None}; lost_t3={lost}; false_bargeins={fb}")
    from collections import Counter
    print("  fail t3 texts:", Counter((x[1], x[2]) for x in fails).most_common(6))
