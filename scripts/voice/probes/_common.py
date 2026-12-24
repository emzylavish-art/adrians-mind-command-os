"""Shared helpers for Voice Stream probes."""

from __future__ import annotations

import json
import math
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Iterable


KEY_ENV = "XAI_VOICE_API_KEY"
DEFAULT_VOICE_BASE_URL = "https://api.x.ai"


def voice_base(raw: str | None = None) -> str:
    """Return validated, trailing-slash-free voice API base URL."""
    val = (os.environ.get("XAI_VOICE_BASE", "") if raw is None else raw).strip()
    if not val:
        return DEFAULT_VOICE_BASE_URL
    parsed = urllib.parse.urlparse(val)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError(f"invalid XAI_VOICE_BASE URL: {val!r}")
    try:
        port = parsed.port
    except ValueError as e:
        raise ValueError(f"invalid XAI_VOICE_BASE URL port: {val!r}") from e
    if port == 0:
        raise ValueError(f"invalid XAI_VOICE_BASE URL port: {val!r}")
    if parsed.query or parsed.fragment:
        raise ValueError(f"XAI_VOICE_BASE must not include query or fragment: {val!r}")
    return val.rstrip("/")


try:
    DEFAULT_VOICE_BASE = voice_base()
except ValueError:
    DEFAULT_VOICE_BASE = DEFAULT_VOICE_BASE_URL


def key_present() -> bool:
    return bool(os.environ.get(KEY_ENV, "").strip())


def redact_secret(text: str) -> str:
    """Ensure the configured API key never appears in probe output."""
    key = os.environ.get(KEY_ENV, "").strip()
    if key and key in text:
        return text.replace(key, "[REDACTED]")
    return text


def _is_finite_number(v: Any) -> bool:
    """True for finite int/float (not bool); huge ints that overflow float() are not finite."""
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return False
    try:
        return math.isfinite(v)
    except OverflowError:
        return False


def _validate_timings(timings_ms: dict[str, float]) -> dict[str, float]:
    out: dict[str, float] = {}
    for k, v in timings_ms.items():
        if not _is_finite_number(v) or v < 0:
            raise ValueError(f"invalid timing for {k!r}: {v!r}")
        out[k] = float(v)
    return out


def summarize_ms(samples: Iterable[float]) -> dict[str, Any]:
    """Summarize finite, non-negative millisecond samples without NaN corruption."""
    vals: list[float] = []
    for s in samples:
        if not _is_finite_number(s) or s < 0:
            raise ValueError(f"invalid sample value: {s!r}")
        vals.append(float(s))
    if not vals:
        return {"n": 0}
    vals.sort()
    n = len(vals)
    return {
        "n": n,
        "p50_ms": round(vals[n // 2], 4),
        "p95_ms": round(vals[min(n - 1, int(n * 0.95))], 4),
        "p99_ms": round(vals[min(n - 1, int(n * 0.99))], 4),
        "max_ms": round(vals[-1], 4),
    }


def _merge_extra(
    payload: dict[str, Any],
    extra: dict[str, Any] | None,
    reserved: frozenset[str],
) -> None:
    if extra is None:
        return
    if not isinstance(extra, dict):
        raise ValueError(f"extra must be a dict, got {type(extra).__name__}")
    overlap = reserved.intersection(extra.keys())
    if overlap:
        raise ValueError(f"extra cannot overwrite reserved keys: {sorted(overlap)}")
    payload.update(extra)


_SKIP_RESERVED = frozenset({"probe", "status", "reason", "ts_unix_ms"})
_OK_RESERVED = frozenset({"probe", "status", "timings_ms", "ts_unix_ms"})
_FAIL_RESERVED = frozenset({"probe", "status", "error", "timings_ms", "ts_unix_ms"})


def skip(probe: str, reason: str, extra: dict[str, Any] | None = None) -> int:
    payload: dict[str, Any] = {
        "probe": probe,
        "status": "SKIPPED",
        "reason": redact_secret(reason),
        "ts_unix_ms": int(time.time() * 1000),
    }
    _merge_extra(payload, extra, _SKIP_RESERVED)
    print(json.dumps(payload, indent=2, allow_nan=False))
    return 0


def ok(probe: str, timings_ms: dict[str, float], extra: dict[str, Any] | None = None) -> int:
    payload: dict[str, Any] = {
        "probe": probe,
        "status": "OK",
        "timings_ms": _validate_timings(timings_ms),
        "ts_unix_ms": int(time.time() * 1000),
    }
    _merge_extra(payload, extra, _OK_RESERVED)
    print(json.dumps(payload, indent=2, allow_nan=False))
    return 0


def fail(
    probe: str,
    error: str,
    timings_ms: dict[str, float] | None = None,
    extra: dict[str, Any] | None = None,
) -> int:
    payload: dict[str, Any] = {
        "probe": probe,
        "status": "FAIL",
        "error": redact_secret(error),
        "ts_unix_ms": int(time.time() * 1000),
    }
    if timings_ms is not None:
        payload["timings_ms"] = _validate_timings(timings_ms)
    _merge_extra(payload, extra, _FAIL_RESERVED)
    print(json.dumps(payload, indent=2, allow_nan=False))
    return 1


def timed_http(
    method: str,
    url: str,
    headers: dict[str, str] | None = None,
    body: bytes | None = None,
    timeout: float = 15.0,
) -> tuple[int, float, str]:
    """Return (status_code, elapsed_ms, body_snippet). Never logs Authorization."""
    if not isinstance(method, str) or not method.strip():
        raise ValueError(f"invalid HTTP method: {method!r}")
    method = method.strip().upper()
    if not _is_finite_number(timeout) or timeout <= 0:
        raise ValueError(f"invalid timeout: {timeout!r}")
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError(f"invalid HTTP URL: {url!r}")
    try:
        port = parsed.port
    except ValueError as e:
        raise ValueError(f"invalid HTTP URL port: {url!r}") from e
    if port == 0:
        raise ValueError(f"invalid HTTP URL port: {url!r}")
    req = urllib.request.Request(url, data=body, method=method)
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read(512)
            elapsed = (time.perf_counter() - t0) * 1000.0
            return resp.status, elapsed, redact_secret(raw.decode("utf-8", errors="replace")[:200])
    except urllib.error.HTTPError as e:
        elapsed = (time.perf_counter() - t0) * 1000.0
        try:
            snippet = e.read(200).decode("utf-8", errors="replace")
        except Exception:
            snippet = str(e)
        return e.code, elapsed, redact_secret(snippet)
    except Exception as e:
        elapsed = (time.perf_counter() - t0) * 1000.0
        return -1, elapsed, redact_secret(str(e))


def auth_headers() -> dict[str, str]:
    key = os.environ.get(KEY_ENV, "").strip()
    if not key:
        raise ValueError(f"{KEY_ENV} is not set")
    return {
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
        "User-Agent": "voice-stream-probe/0.1",
    }
