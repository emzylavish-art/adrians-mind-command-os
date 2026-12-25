#!/usr/bin/env python3
"""Phone-width network latency probe.

Measures public TLS handshake RTT to the xAI API endpoint when reachable,
but full authenticated path is SKIPPED without the key.
"""

from __future__ import annotations

import os
import socket
import ssl
import sys
import time
import urllib.parse

sys.path.insert(0, os.path.dirname(__file__))
from _common import (  # noqa: E402
    MAX_TIMEOUT_S,
    _has_bad_url_chars,
    _is_finite_number,
    auth_headers,
    fail,
    key_present,
    ok,
    partial,
    redact_secret,
    timed_http,
    voice_base,
)


PROBE = "network_latency"


def tls_rtt_ms(url: str, timeout: float = 10.0) -> float:
    if not _is_finite_number(timeout) or timeout <= 0 or float(timeout) > MAX_TIMEOUT_S:
        raise ValueError(f"invalid timeout: {timeout!r}")
    if not isinstance(url, str) or not url.strip() or any(ord(c) < 0x20 or ord(c) == 0x7F for c in url):
        raise ValueError(f"TLS probe requires an https URL string: {url!r}")
    url = url.strip()
    if _has_bad_url_chars(url):
        raise ValueError(f"TLS probe requires an https URL string: {url!r}")
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme != "https" or not parsed.hostname:
        raise ValueError(f"TLS probe requires an https URL with hostname: {url!r}")
    host = parsed.hostname
    try:
        port = parsed.port
    except ValueError as e:
        raise ValueError(f"invalid TLS probe URL port: {url!r}") from e
    if port is None:
        port = 443  # no explicit port (or empty ":") -> default https port
    elif port == 0:
        # `parsed.port or 443` used to silently probe 443 for an explicit ":0".
        raise ValueError(f"invalid TLS probe URL port 0: {url!r}")
    ctx = ssl.create_default_context()
    t0 = time.perf_counter()
    with socket.create_connection((host, port), timeout=float(timeout)) as sock:
        with ctx.wrap_socket(sock, server_hostname=host) as ssock:
            ssock.do_handshake()
    return max(0.0, (time.perf_counter() - t0) * 1000.0)


def main() -> int:
    try:
        base = voice_base()
    except ValueError as e:
        return fail(PROBE, str(e))

    extra = {"target": base, "phone": "not_wired"}
    try:
        raw_tls = tls_rtt_ms(base)
        if not _is_finite_number(raw_tls) or raw_tls < 0:
            raise ValueError(f"invalid TLS RTT measurement: {raw_tls!r}")
        t_tls = round(float(raw_tls), 2)
    except Exception as e:
        return fail(PROBE, f"TLS RTT failed: {e}", extra=extra)

    timings = {"tls_handshake_ms": t_tls}

    if not key_present():
        # Honest: we measured public TLS RTT; authenticated path skipped.
        return partial(
            PROBE,
            "XAI_VOICE_API_KEY absent — authenticated API RTT SKIPPED; TLS handshake measured",
            timings,
            extra,
        )

    try:
        status, t_auth, snippet = timed_http("GET", f"{base}/v1/models", headers=auth_headers())
        if isinstance(status, bool) or not isinstance(status, int) or not (100 <= status <= 599):
            raise ValueError(f"invalid HTTP status: {status!r}")
        if not _is_finite_number(t_auth) or t_auth < 0:
            raise ValueError(f"invalid auth RTT measurement: {t_auth!r}")
    except Exception as e:
        return fail(PROBE, str(e), timings, extra)
    timings["auth_models_ms"] = round(float(t_auth), 2)
    extra["http_status"] = status
    redacted_snippet = redact_secret(str(snippet or ""))
    if status != 200:
        extra["auth_snippet"] = redacted_snippet[:80]
        return fail(PROBE, f"auth/models HTTP {status}: {redacted_snippet[:120]}", timings, extra)
    return ok(PROBE, timings, extra)


if __name__ == "__main__":
    raise SystemExit(main())
