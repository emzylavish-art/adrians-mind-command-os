#!/usr/bin/env python3
"""Tally turn-2 / turn-3 STT text from multi-turn probe summary lines (cycle 811).

Reads probe .out files, takes t2_stt='...' and t3_stt='...' from the per-scenario summary lines,
and reports word error rate against fixed references (lowercase, punctuation stripped).
Usage: probe_wer_tally.py LABEL=glob [LABEL=glob ...]
"""
from __future__ import annotations

import glob
import re
import sys

REF = {"t2": "what is the weather like in lagos", "t3": "and so my fellow americans"}


def norm(s: str) -> list[str]:
    return re.sub(r"[^a-z' ]+", " ", s.lower()).split()


def wer(ref: list[str], hyp: list[str]) -> float:
    d = list(range(len(hyp) + 1))
    for i, r in enumerate(ref, 1):
        prev, d[0] = d[0], i
        for j, h in enumerate(hyp, 1):
            cur = min(d[j] + 1, d[j - 1] + 1, prev + (r != h))
            prev, d[j] = d[j], cur
    return d[len(hyp)] / max(1, len(ref))


def main() -> None:
    for arg in sys.argv[1:]:
        label, _, pat = arg.partition("=")
        files = sorted(glob.glob(pat))
        for turn in ("t2", "t3"):
            hyps = []
            for f in files:
                for line in open(f, encoding="utf-8", errors="replace"):
                    if " ok=" not in line:
                        continue
                    m = re.search(turn + r"_stt='([^']*)'", line)
                    if m:
                        hyps.append(m.group(1))
            if not hyps:
                continue
            ws = [wer(norm(REF[turn]), norm(h)) for h in hyps]
            exact = sum(w == 0 for w in ws)
            print(f"{label} {turn}: n={len(ws)} files={len(files)} mean_wer={sum(ws)/len(ws):.3f} exact={exact}/{len(ws)} max={max(ws):.2f}")
            for h, w in sorted(zip(hyps, ws), key=lambda x: -x[1])[:4]:
                if w > 0:
                    print(f"   {w:.2f}  {h!r}")


if __name__ == "__main__":
    main()
