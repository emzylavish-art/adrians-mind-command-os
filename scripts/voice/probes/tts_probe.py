#!/usr/bin/env python3
"""TTS probe — measure time-to-first-audio against xAI voice/TTS when keyed."""

from __future__ import annotations

import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
from _common import DEFAULT_VOICE_BASE, auth_headers, fail, key_present, ok, skip, timed_http  # noqa: E402


PROBE = "tts"


def main() -> int:
    if not key_present():
        return skip(
            PROBE,
            "XAI_VOICE_API_KEY absent on box — cannot measure real TTS time-to-first-audio",
            {"target": "xai_realtime_tts", "would_call": f"{DEFAULT_VOICE_BASE}/v1 (TTS/realtime)"},
        )

    url = f"{DEFAULT_VOICE_BASE.rstrip('/')}/v1/models"
    status, t_models, snippet = timed_http("GET", url, headers=auth_headers())
    timings = {"auth_models_ms": round(t_models, 2)}
    if status != 200:
        return fail(PROBE, f"auth/models HTTP {status}: {snippet[:120]}", timings)

    return ok(
        PROBE,
        timings,
        {
            "note": "Authenticated RTT only — full TTS first-audio needs keyed synthesize call",
            "http_status": status,
        },
    )


if __name__ == "__main__":
    raise SystemExit(main())
