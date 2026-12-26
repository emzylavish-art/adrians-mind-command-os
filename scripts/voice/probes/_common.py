"""Shared helpers for Voice Stream probes."""

from __future__ import annotations

import json
import math
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Mapping
from typing import Any, Iterable


KEY_ENV = "XAI_VOICE_API_KEY"
DEFAULT_VOICE_BASE_URL = "https://api.x.ai"
MAX_TIMEOUT_S = 300.0
MAX_URL_CHARS = 4096
MAX_HTTP_BODY_BYTES = 10 * 1024 * 1024
MAX_SAMPLES = 1_000_000
MAX_REDACT_DEPTH = 32


def _has_control_chars(s: str) -> bool:
    return any(ord(c) < 0x20 or ord(c) == 0x7F for c in s)


def _has_bad_url_chars(url: str) -> bool:
    return any(ord(c) < 0x20 or ord(c) == 0x7F or c.isspace() for c in url)


def voice_base(raw: str | None = None) -> str:
    """Return validated, trailing-slash-free voice API base URL."""
    if raw is not None and not isinstance(raw, str):
        raise ValueError(f"invalid XAI_VOICE_BASE URL: {raw!r}")
    raw_val = os.environ.get("XAI_VOICE_BASE", "") if raw is None else raw
    if any(ord(c) < 0x20 or ord(c) == 0x7F for c in raw_val):
        raise ValueError(f"invalid XAI_VOICE_BASE URL: {raw_val!r}")
    val = raw_val.strip()
    if not val:
        return DEFAULT_VOICE_BASE_URL
    if len(val) > MAX_URL_CHARS:
        raise ValueError(f"XAI_VOICE_BASE URL exceeds {MAX_URL_CHARS} chars")
    if _has_bad_url_chars(val):
        raise ValueError(f"invalid XAI_VOICE_BASE URL: {val!r}")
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


_SECRET_ENVS = (KEY_ENV, "XAI_API_KEY", "OPENAI_API_KEY", "XAI_MANAGEMENT_API_KEY")


def redact_secret(text: Any) -> str:
    """Ensure configured API keys never appear in probe output."""
    s = text if isinstance(text, str) else str(text)
    for env_name in _SECRET_ENVS:
        key = os.environ.get(env_name, "").strip()
        if key and key in s:
            s = s.replace(key, "[REDACTED]")
    return s


def _redact_value(value: Any, _depth: int = 0, _seen: set[int] | None = None) -> Any:
    if isinstance(value, str):
        return redact_secret(value)
    if not isinstance(value, (Mapping, list, tuple)):
        return value
    if _depth >= MAX_REDACT_DEPTH:
        raise ValueError(f"payload nesting exceeds maximum depth {MAX_REDACT_DEPTH}")
    seen = set() if _seen is None else _seen
    obj_id = id(value)
    if obj_id in seen:
        raise ValueError("circular reference in probe payload")
    seen.add(obj_id)
    try:
        if isinstance(value, Mapping):
            return {
                (redact_secret(k) if isinstance(k, str) else k): _redact_value(v, _depth + 1, seen)
                for k, v in value.items()
            }
        if isinstance(value, list):
            return [_redact_value(v, _depth + 1, seen) for v in value]
        return tuple(_redact_value(v, _depth + 1, seen) for v in value)
    finally:
        seen.discard(obj_id)


def _is_finite_number(v: Any) -> bool:
    """True for finite int/float (not bool); huge ints that overflow float() are not finite."""
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return False
    try:
        return math.isfinite(v)
    except OverflowError:
        return False


def _validate_timings(timings_ms: Mapping[str, float]) -> dict[str, float]:
    if not isinstance(timings_ms, Mapping):
        raise ValueError(f"timings_ms must be a dict/mapping, got {type(timings_ms).__name__}")
    out: dict[str, float] = {}
    for k, v in timings_ms.items():
        if not isinstance(k, str) or not k.strip() or _has_control_chars(k):
            raise ValueError(f"invalid timing key: {k!r}")
        if not _is_finite_number(v) or v < 0:
            raise ValueError(f"invalid timing for {k!r}: {v!r}")
        out[k] = float(v)
    return out


def summarize_ms(samples: Iterable[float]) -> dict[str, Any]:
    """Summarize finite, non-negative millisecond samples without NaN corruption."""
    if isinstance(samples, (str, bytes, bytearray, memoryview)):
        raise ValueError("samples must be an iterable of numbers, not str/bytes-like")
    try:
        it = iter(samples)
    except TypeError as e:
        raise ValueError(f"samples must be iterable, got {type(samples).__name__}") from e
    vals: list[float] = []
    for s in it:
        if len(vals) >= MAX_SAMPLES:
            raise ValueError(f"samples exceeds maximum length {MAX_SAMPLES}")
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
    extra: Mapping[str, Any] | None,
    reserved: frozenset[str],
) -> None:
    if extra is None:
        return
    if not isinstance(extra, Mapping):
        raise ValueError(f"extra must be a dict/mapping, got {type(extra).__name__}")
    for k in extra.keys():
        if not isinstance(k, str) or not k.strip() or _has_control_chars(k):
            raise ValueError(f"invalid extra key: {k!r}")
    overlap = reserved.intersection(extra.keys())
    if overlap:
        raise ValueError(f"extra cannot overwrite reserved keys: {sorted(overlap)}")
    payload.update(_redact_value(extra))


_SKIP_RESERVED = frozenset({"probe", "status", "reason", "ts_unix_ms"})
_OK_RESERVED = frozenset({"probe", "status", "timings_ms", "ts_unix_ms"})
_PARTIAL_RESERVED = frozenset({"probe", "status", "reason", "timings_ms", "ts_unix_ms"})
_FAIL_RESERVED = frozenset({"probe", "status", "error", "timings_ms", "ts_unix_ms"})


def _validate_probe_name(probe: str) -> str:
    if not isinstance(probe, str) or not probe.strip() or _has_control_chars(probe):
        raise ValueError(f"probe must be a non-empty str without control chars, got {probe!r}")
    return probe


def skip(probe: str, reason: str, extra: dict[str, Any] | None = None) -> int:
    probe = _validate_probe_name(probe)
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
    probe = _validate_probe_name(probe)
    payload: dict[str, Any] = {
        "probe": probe,
        "status": "OK",
        "timings_ms": _validate_timings(timings_ms),
        "ts_unix_ms": int(time.time() * 1000),
    }
    _merge_extra(payload, extra, _OK_RESERVED)
    print(json.dumps(payload, indent=2, allow_nan=False))
    return 0


def partial(
    probe: str,
    reason: str,
    timings_ms: dict[str, float],
    extra: dict[str, Any] | None = None,
) -> int:
    probe = _validate_probe_name(probe)
    payload: dict[str, Any] = {
        "probe": probe,
        "status": "PARTIAL",
        "reason": redact_secret(reason),
        "timings_ms": _validate_timings(timings_ms),
        "ts_unix_ms": int(time.time() * 1000),
    }
    _merge_extra(payload, extra, _PARTIAL_RESERVED)
    print(json.dumps(payload, indent=2, allow_nan=False))
    return 0


def fail(
    probe: str,
    error: str,
    timings_ms: dict[str, float] | None = None,
    extra: dict[str, Any] | None = None,
) -> int:
    probe = _validate_probe_name(probe)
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
    if (
        not isinstance(method, str)
        or not method.strip()
        or _has_control_chars(method)
        or any(c.isspace() for c in method.strip())
    ):
        raise ValueError(f"invalid HTTP method: {method!r}")
    method = method.strip().upper()
    if not _is_finite_number(timeout) or timeout <= 0 or float(timeout) > MAX_TIMEOUT_S:
        raise ValueError(f"invalid timeout: {timeout!r}")
    if not isinstance(url, str) or not url.strip() or any(ord(c) < 0x20 or ord(c) == 0x7F for c in url):
        raise ValueError(f"invalid HTTP URL: {url!r}")
    url = url.strip()
    if len(url) > MAX_URL_CHARS:
        raise ValueError(f"HTTP URL exceeds {MAX_URL_CHARS} chars")
    if _has_bad_url_chars(url):
        raise ValueError(f"invalid HTTP URL: {url!r}")
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError(f"invalid HTTP URL: {url!r}")
    try:
        port = parsed.port
    except ValueError as e:
        raise ValueError(f"invalid HTTP URL port: {url!r}") from e
    if port == 0:
        raise ValueError(f"invalid HTTP URL port: {url!r}")
    if headers is not None and not isinstance(headers, Mapping):
        raise ValueError(f"headers must be a dict/mapping, got {type(headers).__name__}")
    req_body: bytes | None = None
    if body is not None:
        if isinstance(body, (bytes, bytearray)):
            if len(body) > MAX_HTTP_BODY_BYTES:
                raise ValueError(f"request body exceeds maximum {MAX_HTTP_BODY_BYTES} bytes")
            req_body = bytes(body)
        elif isinstance(body, memoryview):
            try:
                if body.nbytes > MAX_HTTP_BODY_BYTES:
                    raise ValueError(f"request body exceeds maximum {MAX_HTTP_BODY_BYTES} bytes")
                req_body = body.tobytes()
            except ValueError as e:
                if "exceeds maximum" in str(e):
                    raise
                raise ValueError(f"invalid request body buffer: {e}") from e
        else:
            raise ValueError(f"body must be bytes-like or None, got {type(body).__name__}")
    req = urllib.request.Request(url, data=req_body, method=method)
    for k, v in (headers or {}).items():
        if not isinstance(k, str) or not isinstance(v, str):
            raise ValueError(f"header names and values must be str, got {k!r}: {v!r}")
        if (
            not k.strip()
            or ":" in k
            or any(ord(c) < 0x20 or ord(c) == 0x7F or c.isspace() for c in k)
            or any((ord(c) < 0x20 and c != "\t") or ord(c) == 0x7F for c in v)
        ):
            raise ValueError(f"invalid header name or value: {k!r}")
        req.add_header(k, v)
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=float(timeout)) as resp:
            raw = resp.read(512)
            elapsed = max(0.0, (time.perf_counter() - t0) * 1000.0)
            return resp.status, elapsed, redact_secret(raw.decode("utf-8", errors="replace"))[:200]
    except urllib.error.HTTPError as e:
        elapsed = max(0.0, (time.perf_counter() - t0) * 1000.0)
        try:
            snippet = e.read(512).decode("utf-8", errors="replace")
        except Exception:
            snippet = str(e)
        finally:
            try:
                e.close()
            except Exception:
                pass
        return e.code, elapsed, redact_secret(snippet)[:200]
    except Exception as e:
        elapsed = max(0.0, (time.perf_counter() - t0) * 1000.0)
        return -1, elapsed, redact_secret(str(e))[:200]


def auth_headers() -> dict[str, str]:
    key = os.environ.get(KEY_ENV, "").strip()
    if not key:
        raise ValueError(f"{KEY_ENV} is not set")
    if any(ord(c) < 0x20 or ord(c) == 0x7F for c in key):
        raise ValueError(f"{KEY_ENV} must not contain CR/LF or control characters")
    return {
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
        "User-Agent": "voice-stream-probe/0.1",
    }
