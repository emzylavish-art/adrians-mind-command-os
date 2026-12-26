#!/usr/bin/env python3
"""Voice-to-voice (<1000ms) budget probe.

Cannot measure real v2v without a live xAI Realtime session + audio harness.
Runs a scripted self-check on XaiRealtimeAdapter's v2v timer and verdict logic
(clearly labelled SCRIPTED), surfaces the last real network TLS probe, and
exits SKIPPED for the live v2v measurement.
"""

from __future__ import annotations

import json
import os
import sys
from collections.abc import Iterable, Mapping

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.abspath(os.path.join(HERE, "..", "..", "..", "server", "xai_realtime")))

from _common import MAX_SAMPLES, _is_finite_number, fail, key_present, redact_secret, skip  # noqa: E402

PROBE = "v2v_budget"
TARGET_MS = 1000
MAX_NETWORK_JSON_BYTES = 1024 * 1024  # 1 MiB


def verdict(samples: Iterable[int | float], target: int | float = TARGET_MS) -> dict:
    if not _is_finite_number(target) or target <= 0:
        raise ValueError(f"invalid target_ms: {target!r}")
    if samples is None or isinstance(samples, (str, bytes, bytearray, memoryview)):
        raise ValueError(f"invalid samples iterable: {samples!r}")
    cleaned: list[int | float] = []
    try:
        for v in samples:
            if len(cleaned) >= MAX_SAMPLES:
                raise ValueError(f"samples exceeds maximum length {MAX_SAMPLES}")
            if not _is_finite_number(v) or v < 0:
                raise ValueError(f"invalid latency sample: {v!r}")
            cleaned.append(v)
    except TypeError as e:
        raise ValueError(f"invalid samples iterable: {samples!r}") from e
    if not cleaned:
        return {"n": 0, "pass": None}
    s = sorted(cleaned)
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
        if os.path.getsize(path) > MAX_NETWORK_JSON_BYTES:
            return None
        with open(path, encoding="utf-8") as f:
            raw = f.read(MAX_NETWORK_JSON_BYTES + 1)
        if len(raw) > MAX_NETWORK_JSON_BYTES:
            return None
        d = json.loads(raw)
        if not isinstance(d, Mapping):
            return None
        summary = {"status": d.get("status"), "timings_ms": d.get("timings_ms"), "ts_unix_ms": d.get("ts_unix_ms")}
        # json.load accepts NaN/Infinity literals; skip() would then crash on allow_nan=False.
        json.dumps(summary, allow_nan=False)
        return summary
    except (OSError, ValueError, TypeError):
        return None


def main() -> int:
    net = last_network()
    try:
        scripted = scripted_self_check()
    except Exception as e:
        return fail(
            PROBE,
            redact_secret(f"scripted XaiRealtimeAdapter v2v_ms self-check raised: {type(e).__name__}: {e}"),
            extra={"target_ms": TARGET_MS, "last_network_probe": net},
        )
    extra = {"target_ms": TARGET_MS, "scripted": scripted, "last_network_probe": net}
    if (
        not isinstance(scripted, Mapping)
        or scripted.get("adapter_measured_equals_fixture") is not True
        or scripted.get("verdict_logic_expected_fail") is not True
    ):
        return fail(PROBE, "scripted XaiRealtimeAdapter v2v_ms self-check failed", extra=extra)
    reason = (
        "XAI_VOICE_API_KEY absent on box; live v2v not measured"
        if not key_present()
        else "Key present but no realtime session harness on box; live v2v not measured"
    )
    return skip(PROBE, reason, extra)


if __name__ == "__main__":
    raise SystemExit(main())
