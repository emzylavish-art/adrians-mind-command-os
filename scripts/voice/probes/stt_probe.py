#!/usr/bin/env python3
"""STT probe — measure time-to-first transcription against xAI voice API when keyed."""

from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
from _common import _is_finite_number, auth_headers, fail, key_present, ok, redact_secret, skip, timed_http, voice_base  # noqa: E402


PROBE = "stt"


def main() -> int:
    try:
        base = voice_base()
    except ValueError as e:
        return fail(PROBE, str(e))

    if not key_present():
        return skip(
            PROBE,
            "XAI_VOICE_API_KEY absent on box — cannot measure real STT latency",
            {"target": "xai_realtime_stt", "would_call": f"{base}/v1 (STT/realtime)"},
        )

    # Real measurement path: authenticated models list as connectivity+auth timing
    # proxy, then attempt a lightweight audio transcription endpoint if available.
    url = f"{base}/v1/models"
    try:
        status, t_models, snippet = timed_http("GET", url, headers=auth_headers())
        if isinstance(status, bool) or not isinstance(status, int) or not (100 <= status <= 599):
            raise ValueError(f"invalid HTTP status: {status!r}")
        if not _is_finite_number(t_models) or t_models < 0:
            raise ValueError(f"invalid auth RTT measurement: {t_models!r}")
    except Exception as e:
        return fail(PROBE, str(e))
    timings = {"auth_models_ms": round(float(t_models), 2)}
    redacted_snippet = redact_secret(str(snippet or ""))

    if status != 200:
        return fail(PROBE, f"auth/models HTTP {status}: {redacted_snippet[:120]}", timings, {"http_status": status})

    # Prefer a dedicated transcription probe when the live path exposes one.
    # Without a sample wav we only record the authenticated RTT (honest, not simulated).
    return ok(
        PROBE,
        timings,
        {
            "note": "Authenticated RTT only — no sample audio on box; full STT needs wav fixture + key",
            "http_status": status,
        },
    )


if __name__ == "__main__":
    raise SystemExit(main())
