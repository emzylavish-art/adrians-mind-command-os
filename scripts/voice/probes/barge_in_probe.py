#!/usr/bin/env python3
"""Barge-in probe — measure cancel-to-mute latency.

Without a live duplex session + mic, this cannot produce a real &lt;150ms number.
Exits SKIPPED when XAI_VOICE_API_KEY is absent; with key, still needs a session
fixture (honest: reports what's measurable).
"""

from __future__ import annotations

import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
from _common import key_present, ok, skip  # noqa: E402


PROBE = "barge_in"
TARGET_MS = 150.0


def local_cancel_loop_ms(iterations: int = 1000) -> float:
    """Measure pure in-process cancel flag flip cost (not end-to-end barge-in)."""
    flag = {"speaking": True}

    def cancel():
        flag["speaking"] = False

    t0 = time.perf_counter()
    for _ in range(iterations):
        flag["speaking"] = True
        cancel()
        assert flag["speaking"] is False
    return ((time.perf_counter() - t0) / iterations) * 1000.0


def main() -> int:
    local_ms = round(local_cancel_loop_ms(), 4)
    if not key_present():
        return skip(
            PROBE,
            "XAI_VOICE_API_KEY absent on box — cannot measure end-to-end barge-in against live duplex",
            {
                "target_ms": TARGET_MS,
                "local_cancel_flag_ms": local_ms,
                "note": "local_cancel_flag_ms is in-process only; NOT voice-to-mute latency",
            },
        )

    # Key present but no live session harness on this box yet.
    return skip(
        PROBE,
        "Key present but no live duplex session fixture on box — end-to-end barge-in not measured",
        {
            "target_ms": TARGET_MS,
            "local_cancel_flag_ms": local_ms,
            "note": "Wire Speak State session + TTS playing before claiming <150ms",
        },
    )


if __name__ == "__main__":
    raise SystemExit(main())
