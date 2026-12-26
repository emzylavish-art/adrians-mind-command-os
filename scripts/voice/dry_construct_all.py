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
import types
from collections.abc import Mapping
from pathlib import Path
from typing import Sequence

ROOT = Path(__file__).resolve().parents[2]
SERVER = ROOT / "server"
MAX_MODE_CHARS = 64
MAX_PATH_CHARS = 4096
MAX_ERROR_CHARS = 2048

MODES = types.MappingProxyType({
    "pipecat": SERVER / "pipecat" / "pipeline.py",
    "pipecat_ws": SERVER / "pipecat" / "ws_server.py",
    "whisper_loop": SERVER / "whisper_loop" / "loop.py",
    "xai_realtime": SERVER / "xai_realtime" / "adapter.py",
    # whisper_loop built with the real faster-whisper STT and VS_WHISPER_LOOP_PROFILE=fast;
    # passes only if FasterWhisperSTT (not the stub) was built with prefix commit + auto window.
    "whisper_loop_fast": SERVER / "whisper_loop" / "loop.py",
})
ENV = types.MappingProxyType({
    "whisper_loop_fast": types.MappingProxyType(
        {"VS_WHISPER_STT": "faster", "VS_WHISPER_LOOP_PROFILE": "fast"}
    ),
})
ISOLATED_ENV_KEYS = (
    "VS_WHISPER_STT",
    "VS_WHISPER_LOOP_PROFILE",
    "VS_WHISPER_PREFIX",
    "VS_WHISPER_CHUNK",
    "VS_LLM_STRIP_END",
)
ISOLATED_MODES = frozenset({"whisper_loop", "whisper_loop_fast"})
EXPECT_MODE = types.MappingProxyType({"whisper_loop_fast": "whisper_loop", "pipecat_ws": "pipecat"})


def _has_control_chars(s: str) -> bool:
    return any(ord(c) < 0x20 or ord(c) == 0x7F for c in s)


def _validate_path(mode: str, path: os.PathLike[str] | str) -> Path:
    if not isinstance(path, (str, os.PathLike)):
        raise ValueError(f"mode {mode!r} path must be a Path or str, got {type(path).__name__}")
    raw = os.fspath(path)
    if not isinstance(raw, str) or not raw.strip():
        raise ValueError(f"mode {mode!r} path must be a clean non-empty path")
    if len(raw) > MAX_PATH_CHARS:
        raise ValueError(f"mode {mode!r} path exceeds maximum length ({len(raw)} > {MAX_PATH_CHARS})")
    if _has_control_chars(raw):
        raise ValueError(f"mode {mode!r} path must not contain NUL or ASCII control characters")
    return Path(raw)


def _load(mode: str, path: os.PathLike[str] | str):
    if (
        not isinstance(mode, str)
        or not mode.strip()
        or len(mode) > MAX_MODE_CHARS
        or _has_control_chars(mode)
    ):
        raise ValueError(f"mode must be a clean non-empty str <= {MAX_MODE_CHARS} chars, got {mode!r}")
    path = _validate_path(mode, path)
    if not path.is_file():
        raise FileNotFoundError(f"mode {mode!r} module not found: {path}")
    for p in (str(path.parent), str(SERVER / "speak_state")):
        if p not in sys.path:
            sys.path.insert(0, p)
    spec = importlib.util.spec_from_file_location(f"vs_{mode}", path)
    if spec is None or spec.loader is None:
        raise ImportError(f"could not create module spec for mode {mode!r}: {path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _normalize_modes(modes: list[str]) -> list[str]:
    if isinstance(modes, (str, bytes)):
        raise ValueError("modes must be a non-empty sequence of mode names, not str/bytes")
    try:
        items = list(modes)
    except TypeError as e:
        raise ValueError(f"modes must be a non-empty iterable, got {type(modes).__name__}") from e
    if not items:
        raise ValueError("modes must be non-empty")
    deduped: list[str] = []
    seen: set[str] = set()
    for m in items:
        if not isinstance(m, str) or m not in MODES:
            raise ValueError(f"unknown mode: {m!r}")
        if m not in seen:
            seen.add(m)
            deduped.append(m)
    return deduped


def run(modes: list[str]) -> dict:
    requested = _normalize_modes(modes)
    results = {}
    for m in requested:
        t0 = time.perf_counter()
        env_keys = set(ENV.get(m, {}))
        if m in ISOLATED_MODES:
            env_keys.update(ISOLATED_ENV_KEYS)
        saved = {k: os.environ.get(k) for k in env_keys}
        try:
            if m in ISOLATED_MODES:
                for k in ISOLATED_ENV_KEYS:
                    os.environ.pop(k, None)
            os.environ.update(ENV.get(m, {}))
            with contextlib.redirect_stdout(io.StringIO()):
                r = _load(m, MODES[m]).dry_construct()
            elapsed_ms = max(0.0, round((time.perf_counter() - t0) * 1000, 1))
            if not isinstance(r, Mapping):
                results[m] = {
                    "ok": False,
                    "error": f"dry_construct() returned {type(r).__name__}, expected dict",
                    "ms": elapsed_ms,
                }
                continue
            expected_mode = EXPECT_MODE.get(m, m)
            actual_mode = r.get("mode")
            ok = r.get("ok") is True and actual_mode == expected_mode
            if m == "whisper_loop_fast":
                proc_types = r.get("processor_types")
                st = r.get("stt_settings")
                ok = (
                    ok
                    and isinstance(proc_types, (list, tuple))
                    and "FasterWhisperSTT" in proc_types
                    and isinstance(st, Mapping)
                    and st.get("prefix") is True
                    and st.get("chunk_auto") is True
                )
            entry = {"ok": ok, "mode": actual_mode, "ms": elapsed_ms}
            if actual_mode != expected_mode:
                entry["expected_mode"] = expected_mode
            if "stt_settings" in r:
                entry["stt_settings"] = r["stt_settings"]
            try:
                # The CLI prints with allow_nan=False; a NaN/Inf or non-serializable field
                # must fail this mode instead of crashing the whole gate with a traceback.
                json.dumps(entry, allow_nan=False)
            except (TypeError, ValueError) as e:
                entry = {
                    "ok": False,
                    "error": f"dry_construct() result is not strict-JSON serializable: {type(e).__name__}: {e}",
                    "ms": elapsed_ms,
                }
            results[m] = entry
        except Exception as e:  # report, never hide
            err_msg = f"{type(e).__name__}: {e}"
            if len(err_msg) > MAX_ERROR_CHARS:
                err_msg = err_msg[: MAX_ERROR_CHARS - 3] + "..."
            results[m] = {
                "ok": False,
                "error": err_msg,
                "ms": max(0.0, round((time.perf_counter() - t0) * 1000, 1)),
            }
        finally:
            for k, v in saved.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v
    return {"ok": bool(results) and all(v["ok"] is True for v in results.values()), "modes": results}


def main(argv: Sequence[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=sorted(MODES), action="append")
    a = ap.parse_args(argv)
    out = run(a.mode or list(MODES))
    print(json.dumps(out, indent=2, allow_nan=False))
    return 0 if isinstance(out, Mapping) and out.get("ok") is True else 1


if __name__ == "__main__":
    raise SystemExit(main())
