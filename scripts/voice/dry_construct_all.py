"""Single pass/fail gate: dry-construct every speak-path mode (pipecat, whisper_loop, xai_realtime).

Lives outside server/ on purpose: running a script from server/ puts server/ on sys.path and
server/pipecat/ would shadow the real pipecat package. Each module is loaded by file path.
Usage: server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py [--mode M]
Exit 0 only if every requested mode returns ok=true. No network, no secrets.
"""

from __future__ import annotations

import argparse
import contextlib
import importlib.util
import io
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SERVER = ROOT / "server"
MODES = {
    "pipecat": SERVER / "pipecat" / "pipeline.py",
    "whisper_loop": SERVER / "whisper_loop" / "loop.py",
    "xai_realtime": SERVER / "xai_realtime" / "adapter.py",
}


def _load(mode: str, path: Path):
    for p in (str(path.parent), str(SERVER / "speak_state")):
        if p not in sys.path:
            sys.path.insert(0, p)
    spec = importlib.util.spec_from_file_location(f"vs_{mode}", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def run(modes: list[str]) -> dict:
    results = {}
    for m in modes:
        t0 = time.perf_counter()
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                r = _load(m, MODES[m]).dry_construct()
            results[m] = {"ok": bool(r.get("ok")), "mode": r.get("mode"),
                          "ms": round((time.perf_counter() - t0) * 1000, 1)}
        except Exception as e:  # report, never hide
            results[m] = {"ok": False, "error": f"{type(e).__name__}: {e}"}
    return {"ok": all(v["ok"] and v.get("mode") == k for k, v in results.items()), "modes": results}


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=sorted(MODES), action="append")
    a = ap.parse_args()
    out = run(a.mode or list(MODES))
    print(json.dumps(out, indent=2))
    sys.exit(0 if out["ok"] else 1)
