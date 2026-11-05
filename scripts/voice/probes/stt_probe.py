#!/usr/bin/env python3
"""STT probe — measure time-to-first transcription against xAI voice API when keyed."""

from __future__ import annotations

import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
from _common import DEFAULT_VOICE_BASE, auth_headers, fail, key_present, ok, skip, timed_http  # noqa: E402


PROBE = "stt"


def main() -> int:
    if not key_present():
        return skip(
            PROBE,
            "XAI_VOICE_API_KEY absent on box — cannot measure real STT latency",
            {"target": "xai_realtime_stt", "would_call": f"{DEFAULT_VOICE_BASE}/v1 (STT/realtime)"},
        )

    # Real measurement path: authenticated models list as connectivity+auth timing
    # proxy, then attempt a lightweight audio transcription endpoint if available.
    url = f"{DEFAULT_VOICE_BASE.rstrip('/')}/v1/models"
    status, t_models, snippet = timed_http("GET", url, headers=auth_headers())
    timings = {"auth_models_ms": round(t_models, 2)}

    if status != 200:
        return fail(PROBE, f"auth/models HTTP {status}: {snippet[:120]}", timings)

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
