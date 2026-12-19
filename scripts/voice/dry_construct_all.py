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
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SERVER = ROOT / "server"
MODES = {
    "pipecat": SERVER / "pipecat" / "pipeline.py",
    "pipecat_ws": SERVER / "pipecat" / "ws_server.py",
    "whisper_loop": SERVER / "whisper_loop" / "loop.py",
    "xai_realtime": SERVER / "xai_realtime" / "adapter.py",
    # whisper_loop built with the real faster-whisper STT and VS_WHISPER_LOOP_PROFILE=fast;
    # passes only if FasterWhisperSTT (not the stub) was built with prefix commit + auto window.
    "whisper_loop_fast": SERVER / "whisper_loop" / "loop.py",
}
ENV = {"whisper_loop_fast": {"VS_WHISPER_STT": "faster", "VS_WHISPER_LOOP_PROFILE": "fast"}}
EXPECT_MODE = {"whisper_loop_fast": "whisper_loop", "pipecat_ws": "pipecat"}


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
        saved = {k: os.environ.get(k) for k in ENV.get(m, {})}
        os.environ.update(ENV.get(m, {}))
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                r = _load(m, MODES[m]).dry_construct()
            ok = bool(r.get("ok"))
            if m == "whisper_loop_fast":
                st = r.get("stt_settings") or {}
                ok = ok and "FasterWhisperSTT" in r.get("processor_types", []) and st.get("prefix") is True \
                    and st.get("chunk_auto") is True
            results[m] = {"ok": ok, "mode": r.get("mode"), "ms": round((time.perf_counter() - t0) * 1000, 1)}
            if "stt_settings" in r:
                results[m]["stt_settings"] = r["stt_settings"]
        except Exception as e:  # report, never hide
            results[m] = {"ok": False, "error": f"{type(e).__name__}: {e}"}
        finally:
            for k, v in saved.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v
    return {"ok": all(v["ok"] and v.get("mode") == EXPECT_MODE.get(k, k) for k, v in results.items()),
            "modes": results}


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=sorted(MODES), action="append")
    a = ap.parse_args()
    out = run(a.mode or list(MODES))
    print(json.dumps(out, indent=2))
    sys.exit(0 if out["ok"] else 1)
