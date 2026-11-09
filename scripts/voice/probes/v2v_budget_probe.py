#!/usr/bin/env python3
"""Voice-to-voice budget probe: user stops speaking -> first reply audio, target < 1000 ms.

Live: needs XAI_VOICE_API_KEY and a realtime session (not on box yet) -> SKIPPED.
Always runs a SCRIPTED self-check that the xai_realtime adapter measures v2v correctly and
that the budget verdict logic works. Scripted numbers are fixtures, not measurements.
Also reports the last real network number from probe-results/network_latency.json if present.
"""

from __future__ import annotations

import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.abspath(os.path.join(HERE, "..", "..", "..", "server", "xai_realtime")))
from _common import key_present, skip  # noqa: E402

PROBE = "v2v_budget"
TARGET_MS = 1000


def verdict(samples: list[int], target: int = TARGET_MS) -> dict:
    if not samples:
        return {"n": 0, "pass": None}
    s = sorted(samples)
    p50, p95 = s[len(s) // 2], s[min(len(s) - 1, int(len(s) * 0.95))]
    return {"n": len(s), "p50_ms": p50, "p95_ms": p95, "pass": p95 < target}


def scripted_self_check() -> dict:
    from adapter import XaiRealtimeAdapter

    fixture_gaps = [450, 700, 980, 1200]  # FIXTURE values to exercise the logic
    clock = {"t": 0.0}
    a = XaiRealtimeAdapter(emit=lambda e: None, clock_ms=lambda: clock["t"])
    for g in fixture_gaps:
        a.on_server_message({"type": "input_audio_buffer.speech_stopped"})
        clock["t"] += g
        a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA="})
        a.on_server_message({"type": "response.done"})
        clock["t"] += 1000
    return {
        "kind": "SCRIPTED fixture, not a measurement",
        "adapter_measured_equals_fixture": a.v2v_ms == fixture_gaps,
        "verdict_logic": verdict(a.v2v_ms),
        "verdict_logic_expected_fail": verdict(a.v2v_ms)["pass"] is False,
    }


def last_network() -> dict | None:
    path = os.path.join(HERE, "..", "..", "..", "probe-results", "network_latency.json")
    try:
        with open(path) as f:
            d = json.load(f)
        return {"status": d.get("status"), "timings_ms": d.get("timings_ms"), "ts_unix_ms": d.get("ts_unix_ms")}
    except (OSError, ValueError):
        return None


def main() -> int:
    extra = {"target_ms": TARGET_MS, "scripted": scripted_self_check(), "last_network_probe": last_network()}
    reason = ("XAI_VOICE_API_KEY absent on box; live v2v not measured" if not key_present()
              else "Key present but no realtime session harness on box; live v2v not measured")
    return skip(PROBE, reason, extra)


if __name__ == "__main__":
    raise SystemExit(main())
