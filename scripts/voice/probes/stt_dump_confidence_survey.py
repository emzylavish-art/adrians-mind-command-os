# Cycle 869: offline survey of decoder confidence on dumped STT inputs (stt-dumps/*/index.jsonl, VS_WHISPER_DUMP_DIR runs c827-c835).
# Labels by transcript text only: "script" = matches a probe user fixture (fellow America(ns) / weather ... Lagos family);
# "off" = off-script text (echo/hallucination candidates). Text labelling is a heuristic, not ground truth.
from __future__ import annotations
import glob, json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SCRIPT_RE = re.compile(r"fellow|americ|lagos|weather|wetter|water|what is|and so|labas|legos", re.I)


def label(text: str) -> str:
    t = text.strip()
    if not t:
        return "empty"
    return "script" if SCRIPT_RE.search(t) else "off"


def row_metrics(row: dict) -> dict | None:
    raw = row.get("raw") or []
    lps = [s["lp"] for s in raw if s.get("lp") is not None]
    nsps = [s["nsp"] for s in raw if s.get("nsp") is not None]
    crs = [s["cr"] for s in raw if s.get("cr") is not None]
    if not lps:
        return None
    return {"min_lp": min(lps), "max_nsp": max(nsps) if nsps else None, "max_cr": max(crs) if crs else None}


def pct(xs, q):
    xs = sorted(xs)
    if not xs:
        return None
    k = min(len(xs) - 1, max(0, round(q * (len(xs) - 1))))
    return xs[k]


def main(argv: list[str]) -> int:
    rows = []
    for f in sorted(glob.glob(str(ROOT / "stt-dumps" / "*" / "index.jsonl"))):
        run = Path(f).parent.name
        for line in open(f, encoding="utf-8"):
            if not line.strip():
                continue
            r = json.loads(line)
            m = row_metrics(r)
            if m is None:
                continue
            rows.append({"run": run, "file": r["file"], "secs": r.get("secs"), "text": r.get("text", ""), "label": label(r.get("text", "")), **m})
    out = {"n": len(rows)}
    for lab in ("script", "off"):
        sub = [r for r in rows if r["label"] == lab]
        out[lab] = {"n": len(sub)}
        for k in ("min_lp", "max_nsp", "max_cr", "secs"):
            v = [r[k] for r in sub if r[k] is not None]
            out[lab][k] = {"min": pct(v, 0), "p05": pct(v, .05), "p50": pct(v, .5), "p95": pct(v, .95), "max": pct(v, 1)}
    off = [r for r in rows if r["label"] == "off"]
    out["off_rows"] = [{k: r[k] for k in ("run", "file", "secs", "text", "min_lp", "max_nsp", "max_cr")} for r in off]
    # candidate gates: how many off vs script turns each would drop
    gates = {}
    for thr in (-0.9, -1.0, -1.1, -1.2):
        gates[f"lp<{thr}"] = [sum(r["min_lp"] < thr for r in off), sum(r["min_lp"] < thr for r in rows if r["label"] == "script")]
    for thr in (0.3, 0.4, 0.5, 0.6):
        gates[f"nsp>{thr}"] = [sum((r["max_nsp"] or 0) > thr for r in off), sum((r["max_nsp"] or 0) > thr for r in rows if r["label"] == "script")]
    for lt, nt in ((-0.8, 0.3), (-0.9, 0.2), (-1.0, 0.3)):
        gates[f"lp<{lt}&nsp>{nt}"] = [sum(r["min_lp"] < lt and (r["max_nsp"] or 0) > nt for r in off), sum(r["min_lp"] < lt and (r["max_nsp"] or 0) > nt for r in rows if r["label"] == "script")]
    out["gates_drop_off_vs_script"] = gates
    print(json.dumps(out, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
