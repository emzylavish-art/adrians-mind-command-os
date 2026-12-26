#!/usr/bin/env python3
"""Barge-in probe — measure cancel-to-mute latency.

Without a live duplex session + mic, this cannot produce a real <150ms number.
Exits SKIPPED when XAI_VOICE_API_KEY is absent; with key, still needs a session
fixture (honest: reports what's measurable).
"""

from __future__ import annotations

from collections.abc import Mapping
import math
import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
from _common import fail, key_present, ok, redact_secret, skip  # noqa: E402


PROBE = "barge_in"
TARGET_MS = 150.0
MAX_ITERATIONS = 100_000
MAX_RUNS = 1_000


def _is_pos_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 0 < value <= sys.maxsize


def _require_pos_int(value: int, name: str, max_value: int | None = None) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ValueError(f"{name} must be a positive int, got {value!r}")
    if max_value is not None and value > max_value:
        raise ValueError(f"{name} must be <= {max_value}, got {value!r}")
    return value


def _safe_round(value: object, ndigits: int = 4) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"metric must be a finite number, got {value!r}")
    try:
        f = float(value)
    except (OverflowError, ValueError) as e:
        raise ValueError(f"metric overflowed float conversion: {value!r}") from e
    if not math.isfinite(f):
        raise ValueError(f"metric must be finite, got {value!r}")
    return round(f, ndigits)


def local_cancel_loop_ms(iterations: int = 1000) -> float:
    """Measure pure in-process cancel flag flip cost (not end-to-end barge-in)."""
    iterations = _require_pos_int(iterations, "iterations", MAX_ITERATIONS)
    flag = {"speaking": True}

    def cancel():
        flag["speaking"] = False

    t0 = time.perf_counter()
    for _ in range(iterations):
        flag["speaking"] = True
        cancel()
        if flag["speaking"] is not False:
            raise RuntimeError("cancel flag did not clear")
    return max(0.0, ((time.perf_counter() - t0) / iterations) * 1000.0)


_ADAPTER_DIR = os.path.join(os.path.dirname(__file__), "..", "..", "..", "server", "xai_realtime")


def scripted_adapter_timeline(iterations: int = 500) -> dict:
    """Drive XaiRealtimeAdapter with a scripted event timeline (injected clock, no audio).

    Checks echo-guard decisions and times in-process handling of speech_started -> response.cancel.
    SCRIPTED: not voice-to-mute latency.
    """
    iterations = _require_pos_int(iterations, "iterations", MAX_ITERATIONS)
    adapter_abs = os.path.abspath(_ADAPTER_DIR)
    if adapter_abs not in sys.path:
        sys.path.insert(0, adapter_abs)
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
        handle.append(max(0.0, (time.perf_counter() - t0) * 1000.0))
    handle.sort()
    return {
        "kind": "SCRIPTED (injected clock, no audio, no network)",
        "echo_guard_ms": BARGE_IN_ECHO_GUARD_MS,
        "decisions": decisions,
        "guard_correct": [d["cancel"] for d in decisions] == [False, False, True, True],
        "handle_ms_p50": round(handle[len(handle) // 2], 4),
        "handle_ms_p99": round(handle[min(len(handle) - 1, int(len(handle) * 0.99))], 4),
    }


def bus_xai_realtime_timing(iterations: int = 500) -> dict:
    """Time XaiRealtimeAdapter.on_speak_event(bargein) -> response.cancel returned
    while a reply is playing. SCRIPTED: in-process, no socket, no audio."""
    iterations = _require_pos_int(iterations, "iterations", MAX_ITERATIONS)
    adapter_abs = os.path.abspath(_ADAPTER_DIR)
    if adapter_abs not in sys.path:
        sys.path.insert(0, adapter_abs)
    from adapter import XaiRealtimeAdapter  # noqa: E402

    vals, cancelled = [], 0
    for _ in range(iterations):
        a = XaiRealtimeAdapter(emit=lambda e: None)
        a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA="})
        t0 = time.perf_counter()
        out = a.on_speak_event({"type": "bargein", "source": "vad"})
        vals.append(max(0.0, (time.perf_counter() - t0) * 1000.0))
        cancelled += out == [{"type": "response.cancel"}]
    vals.sort()
    return {
        "kind": "SCRIPTED (adapter only, no socket, no audio)",
        "runs": iterations,
        "cancel_returned": cancelled,
        "bus_to_cancel_ms_p50": round(vals[len(vals) // 2], 4),
        "bus_to_cancel_ms_p99": round(vals[min(len(vals) - 1, int(len(vals) * 0.99))], 4),
    }


_REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))


_MODE_DIRS = {"pipecat": ("server/pipecat", "pipeline"), "whisper_loop": ("server/whisper_loop", "loop")}


def bus_feeder_pipeline_timing(runs: int = 20, mode: str = "pipecat") -> dict:
    """Publish a Speak State bargein from outside a running stub pipeline (pipecat or
    whisper_loop) via SpeakStateBusFeeder and time bus-publish -> StubTTS stopped.

    IN-PROCESS: stub pipeline, no network, no audio, 0.5 ms poll granularity.
    Needs pipecat (server/pipecat/.venv); reports unavailable otherwise.
    """
    runs = _require_pos_int(runs, "runs", MAX_RUNS)
    if not isinstance(mode, str) or mode not in _MODE_DIRS:
        raise ValueError(f"unsupported mode: {mode!r} (expected one of {sorted(_MODE_DIRS)})")
    mode_dir, mod_name = _MODE_DIRS[mode]
    for d in ("server/speak_state", mode_dir):
        p = os.path.join(_REPO, d)
        if p not in sys.path:
            sys.path.insert(0, p)
    try:
        import asyncio

        from pipecat.frames.frames import TranscriptionFrame
        from pipecat.pipeline.pipeline import Pipeline
        from pipecat.tests.utils import SleepFrame, run_test

        from bus_feeder import SpeakStateBusFeeder
        import importlib

        mod = importlib.import_module(mod_name)
        StubLLM, StubTTS = mod.StubLLM, mod.StubTTS
        from speak_state_bridge import SpeakStateBridge
    except Exception as e:  # pragma: no cover - environment dependent
        return {"kind": "UNAVAILABLE", "reason": redact_secret(f"pipecat import failed: {e!r}")}

    async def one() -> float | None:
        tts = StubTTS()
        bridge = SpeakStateBridge(emit=lambda e: None, mode=mode)
        feeder = SpeakStateBusFeeder(bridge)
        out: dict = {}

        async def scenario():
            try:
                for _ in range(500):
                    if tts.speaking:
                        break
                    await asyncio.sleep(0.001)
                if not tts.speaking:
                    return
                t0 = time.perf_counter()
                feeder.publish({"type": "bargein", "source": "vad"})
                for _ in range(1000):
                    if not tts.speaking:
                        out["ms"] = max(0.0, (time.perf_counter() - t0) * 1000.0)
                        break
                    await asyncio.sleep(0.0005)
            finally:
                feeder.close()

        frames = [
            TranscriptionFrame(text="probe", user_id="probe", timestamp="2026-11-09T00:00:00Z"),
            SleepFrame(sleep=0.15),
        ]
        tasks = [
            asyncio.create_task(run_test(Pipeline([StubLLM(), tts, bridge]), frames_to_send=frames)),
            asyncio.create_task(feeder.run()),
            asyncio.create_task(scenario()),
        ]
        try:
            await asyncio.wait_for(asyncio.gather(*tasks), timeout=10.0)
        finally:
            feeder.close()
            pending = [t for t in tasks if not t.done()]
            for t in pending:
                t.cancel()
            if pending:
                await asyncio.gather(*pending, return_exceptions=True)
        return out.get("ms")

    vals = [asyncio.run(one()) for _ in range(runs)]
    got = sorted(v for v in vals if v is not None)
    if not got:
        return {"kind": "IN-PROCESS", "runs": runs, "stopped": 0}
    return {
        "kind": f"IN-PROCESS (stub {mode} pipeline, no network, no audio, 0.5 ms poll)",
        "runs": runs,
        "stopped": len(got),
        "bus_to_tts_stop_ms_p50": round(got[len(got) // 2], 3),
        "bus_to_tts_stop_ms_p95": round(got[min(len(got) - 1, int(len(got) * 0.95))], 3),
        "bus_to_tts_stop_ms_max": round(got[-1], 3),
    }


def mode_switch_router_timing(runs: int = 20) -> dict:
    """Real stub pipecat + whisper_loop pipelines running side by side, one
    SpeakStateBusFeeder feeding a SpeakModeRouter. Times (a) pipeline.mode switch
    publish -> outgoing pipecat StubTTS stopped and (b) the next bargein publish ->
    incoming whisper_loop StubTTS stopped. IN-PROCESS: no network, no audio, 0.5 ms poll.
    """
    runs = _require_pos_int(runs, "runs", MAX_RUNS)
    import importlib.util

    for d in ("server/speak_state", "server/pipecat"):
        p = os.path.join(_REPO, d)
        if p not in sys.path:
            sys.path.insert(0, p)
    try:
        import asyncio

        from pipecat.frames.frames import TranscriptionFrame
        from pipecat.pipeline.pipeline import Pipeline
        from pipecat.tests.utils import SleepFrame, run_test

        from bus_feeder import SpeakStateBusFeeder
        from mode_router import SpeakModeRouter
        from speak_state_bridge import SpeakStateBridge

        def _load(name, rel):
            spec = importlib.util.spec_from_file_location(name, os.path.join(_REPO, rel))
            if spec is None or spec.loader is None:
                raise ImportError(f"could not load module spec for {rel!r}")
            m = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(m)
            return m

        pc = _load("vs_probe_pipecat", "server/pipecat/pipeline.py")
        wl = _load("vs_probe_whisper", "server/whisper_loop/loop.py")
    except Exception as e:  # pragma: no cover - environment dependent
        return {"kind": "UNAVAILABLE", "reason": redact_secret(f"import failed: {e!r}")}

    async def wait(pred, steps, dt):
        for _ in range(steps):
            if pred():
                return True
            await asyncio.sleep(dt)
        return pred()

    async def one():
        tts_pc, tts_wl = pc.StubTTS(), wl.StubTTS()
        br_pc = SpeakStateBridge(emit=lambda e: None, mode="pipecat")
        br_wl = SpeakStateBridge(emit=lambda e: None, mode="whisper_loop")
        router = SpeakModeRouter({"pipecat": br_pc, "whisper_loop": br_wl}, "pipecat")
        feeder = SpeakStateBusFeeder(router)
        out: dict = {}

        async def scenario():
            try:
                if await wait(lambda: tts_pc.speaking and tts_wl.speaking, 500, 0.001):
                    t0 = time.perf_counter()
                    feeder.publish({"type": "pipeline.mode", "mode": "whisper_loop"})
                    if await wait(lambda: not tts_pc.speaking, 1000, 0.0005):
                        out["switch"] = max(0.0, (time.perf_counter() - t0) * 1000.0)
                    out["wl_still_speaking"] = tts_wl.speaking
                    t1 = time.perf_counter()
                    feeder.publish({"type": "bargein", "source": "vad"})
                    if await wait(lambda: not tts_wl.speaking, 1000, 0.0005):
                        out["bargein"] = max(0.0, (time.perf_counter() - t1) * 1000.0)
            finally:
                feeder.close()

        def frames():
            return [
                TranscriptionFrame(text="probe", user_id="probe", timestamp="2026-11-09T00:00:00Z"),
                SleepFrame(sleep=0.2),
            ]

        tasks = [
            asyncio.create_task(run_test(Pipeline([pc.StubLLM(), tts_pc, br_pc]), frames_to_send=frames())),
            asyncio.create_task(run_test(Pipeline([wl.StubLLM(), tts_wl, br_wl]), frames_to_send=frames())),
            asyncio.create_task(feeder.run()),
            asyncio.create_task(scenario()),
        ]
        try:
            await asyncio.wait_for(asyncio.gather(*tasks), timeout=10.0)
        finally:
            feeder.close()
            pending = [t for t in tasks if not t.done()]
            for t in pending:
                t.cancel()
            if pending:
                await asyncio.gather(*pending, return_exceptions=True)
        out["routed"] = dict(router.routed)
        return out

    res = [asyncio.run(one()) for _ in range(runs)]

    def stats(key):
        v = sorted(r[key] for r in res if key in r)
        if not v:
            return {"stopped": 0}
        return {
            "stopped": len(v),
            "p50_ms": round(v[len(v) // 2], 3),
            "p95_ms": round(v[min(len(v) - 1, int(len(v) * 0.95))], 3),
            "max_ms": round(v[-1], 3),
        }

    return {
        "kind": "IN-PROCESS (stub pipecat + whisper_loop pipelines, router + feeder, no network, no audio, 0.5 ms poll)",
        "runs": runs,
        "switch_to_outgoing_tts_stop": stats("switch"),
        "bargein_to_incoming_tts_stop": stats("bargein"),
        "incoming_kept_speaking_through_switch": sum(1 for r in res if r.get("wl_still_speaking")),
        "routed_last_run": res[-1].get("routed") if res else None,
    }


def main() -> int:
    try:
        local_ms = _safe_round(local_cancel_loop_ms(), 4)
        scripted = scripted_adapter_timeline()
        bus = bus_feeder_pipeline_timing(mode="pipecat")
        bus_wl = bus_feeder_pipeline_timing(mode="whisper_loop")
        bus_xai = bus_xai_realtime_timing()
        router_switch = mode_switch_router_timing()
    except Exception as e:
        return fail(PROBE, redact_secret(f"{type(e).__name__}: {e}"))
    common_extra = {
        "target_ms": TARGET_MS,
        "local_cancel_flag_ms": local_ms,
        "scripted_xai_realtime": scripted,
        "bus_feeder_pipecat": bus,
        "bus_feeder_whisper_loop": bus_wl,
        "bus_xai_realtime": bus_xai,
        "mode_switch_router": router_switch,
    }
    if local_ms < 0:
        return fail(PROBE, f"negative local_cancel_flag_ms measurement: {local_ms!r}", extra=common_extra)
    if not isinstance(scripted, Mapping) or scripted.get("guard_correct") is not True:
        return fail(PROBE, "scripted XaiRealtimeAdapter echo-guard self-check failed", extra=common_extra)
    xai_runs = bus_xai.get("runs") if isinstance(bus_xai, Mapping) else None
    xai_cancelled = bus_xai.get("cancel_returned") if isinstance(bus_xai, Mapping) else None
    if (
        not isinstance(bus_xai, Mapping)
        or not _is_pos_int(xai_runs)
        or isinstance(xai_cancelled, bool)
        or xai_cancelled != xai_runs
    ):
        return fail(PROBE, "bus_xai_realtime_timing cancel_returned mismatch", extra=common_extra)
    for label, item in (("bus_feeder_pipecat", bus), ("bus_feeder_whisper_loop", bus_wl)):
        if not isinstance(item, Mapping):
            return fail(
                PROBE,
                f"{label} returned non-mapping: {type(item).__name__}",
                extra=common_extra,
            )
        if "runs" in item and item.get("kind") != "UNAVAILABLE":
            i_runs = item.get("runs")
            i_stopped = item.get("stopped")
            if not _is_pos_int(i_runs) or isinstance(i_stopped, bool) or i_stopped != i_runs:
                return fail(
                    PROBE,
                    f"{label} stopped mismatch ({i_stopped}/{i_runs})",
                    extra=common_extra,
                )
    if not isinstance(router_switch, Mapping):
        return fail(
            PROBE,
            f"mode_switch_router returned non-mapping: {type(router_switch).__name__}",
            extra=common_extra,
        )
    if "runs" in router_switch and router_switch.get("kind") != "UNAVAILABLE":
        r_runs = router_switch.get("runs")
        sw_obj = router_switch.get("switch_to_outgoing_tts_stop")
        bg_obj = router_switch.get("bargein_to_incoming_tts_stop")
        sw_stopped = sw_obj.get("stopped") if isinstance(sw_obj, Mapping) else None
        bg_stopped = bg_obj.get("stopped") if isinstance(bg_obj, Mapping) else None
        kept = router_switch.get("incoming_kept_speaking_through_switch")
        if (
            not _is_pos_int(r_runs)
            or isinstance(sw_stopped, bool)
            or isinstance(bg_stopped, bool)
            or isinstance(kept, bool)
            or sw_stopped != r_runs
            or bg_stopped != r_runs
            or kept != r_runs
        ):
            return fail(
                PROBE,
                f"mode_switch_router self-check mismatch (switch={sw_stopped}/{r_runs}, bargein={bg_stopped}/{r_runs}, kept={kept}/{r_runs})",
                extra=common_extra,
            )
    if not key_present():
        return skip(
            PROBE,
            "XAI_VOICE_API_KEY absent on box — cannot measure end-to-end barge-in against live duplex",
            {
                **common_extra,
                "note": "local_cancel_flag_ms, scripted_xai_realtime, bus_feeder_pipecat, bus_feeder_whisper_loop, bus_xai_realtime and mode_switch_router are in-process only; NOT voice-to-mute latency",
            },
        )

    # Key present but no live session harness on this box yet.
    return skip(
        PROBE,
        "Key present but no live duplex session fixture on box — end-to-end barge-in not measured",
        {
            **common_extra,
            "note": "Wire Speak State session + TTS playing before claiming <150ms",
        },
    )


if __name__ == "__main__":
    raise SystemExit(main())
