"""Shared helpers for Voice Stream probes."""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request
from typing import Any


KEY_ENV = "XAI_VOICE_API_KEY"
# Public xAI realtime / voice endpoints used by the live app path.
# Probes never print the key value.
DEFAULT_VOICE_BASE = os.environ.get("XAI_VOICE_BASE", "https://api.x.ai")


def key_present() -> bool:
    return bool(os.environ.get(KEY_ENV, "").strip())


def skip(probe: str, reason: str, extra: dict[str, Any] | None = None) -> int:
    payload: dict[str, Any] = {
        "probe": probe,
        "status": "SKIPPED",
        "reason": reason,
        "ts_unix_ms": int(time.time() * 1000),
    }
    if extra:
        payload.update(extra)
    print(json.dumps(payload, indent=2))
    return 0


def ok(probe: str, timings_ms: dict[str, float], extra: dict[str, Any] | None = None) -> int:
    payload: dict[str, Any] = {
        "probe": probe,
        "status": "OK",
        "timings_ms": timings_ms,
        "ts_unix_ms": int(time.time() * 1000),
    }
    if extra:
        payload.update(extra)
    print(json.dumps(payload, indent=2))
    return 0


def fail(probe: str, error: str, timings_ms: dict[str, float] | None = None) -> int:
    payload: dict[str, Any] = {
        "probe": probe,
        "status": "FAIL",
        "error": error,
        "ts_unix_ms": int(time.time() * 1000),
    }
    if timings_ms:
        payload["timings_ms"] = timings_ms
    print(json.dumps(payload, indent=2))
    return 1


def timed_http(method: str, url: str, headers: dict[str, str] | None = None, body: bytes | None = None, timeout: float = 15.0) -> tuple[int, float, str]:
    """Return (status_code, elapsed_ms, body_snippet). Never logs Authorization."""
    req = urllib.request.Request(url, data=body, method=method)
    for k, v in (headers or {}).items():
        if k.lower() == "authorization":
            req.add_header(k, v)
        else:
            req.add_header(k, v)
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read(512)
            elapsed = (time.perf_counter() - t0) * 1000.0
            return resp.status, elapsed, raw.decode("utf-8", errors="replace")[:200]
    except urllib.error.HTTPError as e:
        elapsed = (time.perf_counter() - t0) * 1000.0
        try:
            snippet = e.read(200).decode("utf-8", errors="replace")
        except Exception:
            snippet = str(e)
        return e.code, elapsed, snippet
    except Exception as e:
        elapsed = (time.perf_counter() - t0) * 1000.0
        return -1, elapsed, str(e)


def auth_headers() -> dict[str, str]:
    key = os.environ[KEY_ENV].strip()
    return {
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
        "User-Agent": "voice-stream-probe/0.1",
    }
