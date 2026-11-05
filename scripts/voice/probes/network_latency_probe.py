#!/usr/bin/env python3
"""Network / phone-width latency probe.

Measures TCP+TLS RTT to xAI API host (and optional phone-edge host).
Does not require XAI_VOICE_API_KEY for the unauthenticated TLS handshake timing,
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
from _common import DEFAULT_VOICE_BASE, auth_headers, key_present, ok, skip, timed_http  # noqa: E402


PROBE = "network_latency"


def tls_rtt_ms(url: str, timeout: float = 10.0) -> float:
    parsed = urllib.parse.urlparse(url)
    host = parsed.hostname or "api.x.ai"
    port = parsed.port or 443
    ctx = ssl.create_default_context()
    t0 = time.perf_counter()
    with socket.create_connection((host, port), timeout=timeout) as sock:
        with ctx.wrap_socket(sock, server_hostname=host) as ssock:
            ssock.do_handshake()
    return (time.perf_counter() - t0) * 1000.0


def main() -> int:
    base = DEFAULT_VOICE_BASE.rstrip("/")
    try:
        t_tls = round(tls_rtt_ms(base), 2)
    except Exception as e:
        return skip(PROBE, f"TLS RTT failed: {e}", {"target": base})

    timings = {"tls_handshake_ms": t_tls}
    extra = {"target": base, "phone": "not_wired"}

    if not key_present():
        # Honest: we measured public TLS RTT; authenticated path skipped.
        print_payload = {
            "probe": PROBE,
            "status": "PARTIAL",
            "reason": "XAI_VOICE_API_KEY absent — authenticated API RTT SKIPPED; TLS handshake measured",
            "timings_ms": timings,
            **extra,
            "ts_unix_ms": int(time.time() * 1000),
        }
        import json

        print(json.dumps(print_payload, indent=2))
        return 0

    status, t_auth, snippet = timed_http("GET", f"{base}/v1/models", headers=auth_headers())
    timings["auth_models_ms"] = round(t_auth, 2)
    extra["http_status"] = status
    if status != 200:
        extra["auth_snippet"] = snippet[:80]
    return ok(PROBE, timings, extra)


if __name__ == "__main__":
    raise SystemExit(main())
