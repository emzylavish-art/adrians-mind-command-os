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


_ADAPTER_DIR = os.path.join(os.path.dirname(__file__), "..", "..", "..", "server", "xai_realtime")


def scripted_adapter_timeline(iterations: int = 500) -> dict:
    """Drive XaiRealtimeAdapter with a scripted event timeline (injected clock, no audio).

    Checks echo-guard decisions and times in-process handling of speech_started -> response.cancel.
    SCRIPTED: not voice-to-mute latency.
    """
    sys.path.insert(0, os.path.abspath(_ADAPTER_DIR))
    from adapter import BARGE_IN_ECHO_GUARD_MS, XaiRealtimeAdapter  # noqa: E402

    clock = {"t": 1000.0}
    decisions = []
    for offset in (50, 399, 400, 600):
        ev: list = []
        a = XaiRealtimeAdapter(emit=ev.append, clock_ms=lambda: clock["t"])
        clock["t"] = 1000.0
        a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA="})
        clock["t"] = 1000.0 + offset
        out = a.on_server_message({"type": "input_audio_buffer.speech_started"})
        decisions.append({"offset_ms": offset, "cancel": out == [{"type": "response.cancel"}]})
    handle = []
    for _ in range(iterations):
        a = XaiRealtimeAdapter(emit=lambda e: None, clock_ms=lambda: clock["t"])
        clock["t"] = 1000.0
        a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA="})
        clock["t"] = 2000.0
        t0 = time.perf_counter()
        a.on_server_message({"type": "input_audio_buffer.speech_started"})
        handle.append((time.perf_counter() - t0) * 1000.0)
    handle.sort()
    return {
        "kind": "SCRIPTED (injected clock, no audio, no network)",
        "echo_guard_ms": BARGE_IN_ECHO_GUARD_MS,
        "decisions": decisions,
        "guard_correct": [d["cancel"] for d in decisions] == [False, False, True, True],
        "handle_ms_p50": round(handle[len(handle) // 2], 4),
        "handle_ms_p99": round(handle[int(len(handle) * 0.99)], 4),
    }


def main() -> int:
    local_ms = round(local_cancel_loop_ms(), 4)
    scripted = scripted_adapter_timeline()
    if not key_present():
        return skip(
            PROBE,
            "XAI_VOICE_API_KEY absent on box — cannot measure end-to-end barge-in against live duplex",
            {
                "target_ms": TARGET_MS,
                "local_cancel_flag_ms": local_ms,
                "scripted_xai_realtime": scripted,
                "note": "local_cancel_flag_ms and scripted_xai_realtime are in-process only; NOT voice-to-mute latency",
            },
        )

    # Key present but no live session harness on this box yet.
    return skip(
        PROBE,
        "Key present but no live duplex session fixture on box — end-to-end barge-in not measured",
        {
            "target_ms": TARGET_MS,
            "local_cancel_flag_ms": local_ms,
            "scripted_xai_realtime": scripted,
            "note": "Wire Speak State session + TTS playing before claiming <150ms",
        },
    )


if __name__ == "__main__":
    raise SystemExit(main())
