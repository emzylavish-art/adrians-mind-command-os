"""Out-of-pipeline bus feeder drives barge-in in a running pipecat pipeline (in-process)."""

from __future__ import annotations

import asyncio
import sys
import time
from pathlib import Path

_HERE = Path(__file__).resolve().parent
for p in (_HERE, _HERE.parent / "pipecat", _HERE.parent / "xai_realtime"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from pipecat.frames.frames import TranscriptionFrame  # noqa: E402
from pipecat.pipeline.pipeline import Pipeline  # noqa: E402
from pipecat.tests.utils import SleepFrame, run_test  # noqa: E402

from adapter import XaiRealtimeAdapter  # noqa: E402
from bus_feeder import SpeakStateBusFeeder  # noqa: E402
from mode_router import SpeakModeRouter  # noqa: E402
from pipeline import StubLLM, StubTTS  # noqa: E402
from speak_state_bridge import SpeakStateBridge  # noqa: E402

TS = "2026-11-09T00:00:00Z"


async def _scenario(tts, feeder, out):
    # wait (bounded) for the stub TTS to start speaking, then barge in from outside
    for _ in range(500):
        if tts.speaking:
            break
        await asyncio.sleep(0.001)
    assert tts.speaking, "stub TTS never started"
    t0 = time.perf_counter()
    feeder.publish({"type": "bargein", "source": "vad"})
    for _ in range(1000):
        if not tts.speaking:
            break
        await asyncio.sleep(0.0005)
    out["stop_ms"] = (time.perf_counter() - t0) * 1000.0
    feeder.close()


def test_feeder_bargein_stops_tts_from_outside_pipeline():
    tts = StubTTS()
    bridge = SpeakStateBridge(emit=lambda e: None, mode="pipecat")
    feeder = SpeakStateBusFeeder(bridge)
    out: dict = {}
    frames = [
        TranscriptionFrame(text="tell me a story", user_id="u", timestamp=TS),
        SleepFrame(sleep=0.3),
    ]

    async def main():
        await asyncio.gather(
            run_test(Pipeline([StubLLM(), tts, bridge]), frames_to_send=frames),
            feeder.run(),
            _scenario(tts, feeder, out),
        )

    asyncio.run(main())
    assert feeder.handled == 1 and feeder.interrupts == 1
    assert tts.speaking is False
    assert len(feeder.latencies_ms) == 1
    assert out["stop_ms"] < 100.0  # in-process bound, not a live audio number
    print(f"in-process bus->TTS-stop {out['stop_ms']:.2f} ms; enqueue->handled {feeder.latencies_ms[0]:.2f} ms")


def test_feeder_ignores_stale_and_unknown_events():
    bridge = SpeakStateBridge(emit=lambda e: None, mode="pipecat")
    bridge.state.utterance_id = "u2"
    feeder = SpeakStateBusFeeder(bridge)

    async def main():
        feeder.publish({"type": "bargein", "tts_utterance_id": "u1"})
        feeder.publish({"type": "vad.speech_start"})
        feeder.close()
        await feeder.run()

    asyncio.run(main())
    assert feeder.handled == 2 and feeder.interrupts == 0
    assert bridge.state.stale_bargeins == 1 and bridge.state.utterance_id == "u2"


def test_feeder_reset_drains_stale_events_and_resets_router_preserving_stop():
    pc = SpeakStateBridge(emit=lambda e: None, mode="pipecat")
    xai = XaiRealtimeAdapter(emit=lambda e: None)
    pc.state.utterance_id = "utt-stale"
    pc.state.mark_speech_end()
    xai.on_server_message({"type": "response.output_audio.delta", "delta": "AAA="})
    router = SpeakModeRouter({"pipecat": pc, "xai_realtime": xai}, "pipecat")
    feeder = SpeakStateBusFeeder(router)

    async def main():
        feeder.publish({"type": "bargein", "source": "vad"})
        feeder.publish({"type": "vad.speech_end"})
        feeder.close()
        dropped = feeder.reset()
        assert dropped == 2
        assert feeder.dropped_on_reset == 2
        assert pc.state.utterance_id is None and pc.state.speech_end_t is None
        assert xai.utterance_id is None
        await asyncio.wait_for(feeder.run(), timeout=1.0)

    asyncio.run(main())
    assert feeder.handled == 0 and feeder.interrupts == 0


def test_feeder_run_honors_until_event():
    bridge = SpeakStateBridge(emit=lambda e: None, mode="pipecat")
    feeder = SpeakStateBusFeeder(bridge)

    async def main():
        until = asyncio.Event()

        async def trigger_stop():
            await asyncio.sleep(0.01)
            until.set()

        await asyncio.wait_for(
            asyncio.gather(feeder.run(until=until), trigger_stop()),
            timeout=1.0,
        )

    asyncio.run(main())
    assert feeder.handled == 0


def test_feeder_rejects_malformed_and_spoofed_stop_and_guards_bad_t_enq():
    bridge = SpeakStateBridge(emit=lambda e: None, mode="pipecat")
    now_box = [100.0]
    feeder = SpeakStateBusFeeder(bridge, clock=lambda: now_box[0])

    async def main():
        # Malformed payloads and spoofed STOP are rejected by publish()
        assert feeder.publish(None) is False  # type: ignore[arg-type]
        assert feeder.publish("bargein") is False  # type: ignore[arg-type]
        assert feeder.publish({"type": "__stop__"}) is False
        assert feeder.dropped_malformed == 3

        # Direct non-dict item in queue is safely skipped in run()
        feeder.queue.put_nowait("corrupt")  # type: ignore[arg-type]

        # Bad t_enq values never crash run(); backwards clock clamps latency to 0.0
        assert feeder.publish({"type": "vad.speech_start", "t_enq": None}) is True
        assert feeder.publish({"type": "vad.speech_start", "t_enq": "bad"}) is True
        assert feeder.publish({"type": "vad.speech_start", "t_enq": True}) is True
        assert feeder.publish({"type": "vad.speech_start", "t_enq": float("nan")}) is True
        assert feeder.publish({"type": "vad.speech_start", "t_enq": float("inf")}) is True
        assert feeder.publish({"type": "vad.speech_start", "t_enq": 105.0}) is True  # skew > now
        feeder.close()
        await asyncio.wait_for(feeder.run(), timeout=1.0)

    asyncio.run(main())
    assert feeder.dropped_malformed == 4
    assert feeder.handled == 6
    assert feeder.latencies_ms == [0.0]


def test_feeder_until_wins_when_already_set_with_queued_events():
    bridge = SpeakStateBridge(emit=lambda e: None, mode="pipecat")
    feeder = SpeakStateBusFeeder(bridge)

    async def main():
        until = asyncio.Event()
        until.set()
        feeder.publish({"type": "bargein", "source": "vad"})
        await asyncio.wait_for(feeder.run(until=until), timeout=1.0)

    asyncio.run(main())
    assert feeder.handled == 0 and feeder.interrupts == 0


def test_feeder_bounds_latencies_handles_raising_clock_and_validates_init():
    bridge = SpeakStateBridge(emit=lambda e: None, mode="pipecat")

    # Eager validation of bridge, clock, and max_latency_samples
    for fn in (
        lambda: SpeakStateBusFeeder(object()),
        lambda: SpeakStateBusFeeder(bridge, clock="bad"),  # type: ignore[arg-type]
        lambda: SpeakStateBusFeeder(bridge, max_latency_samples=0),
        lambda: SpeakStateBusFeeder(bridge, max_latency_samples=-5),
        lambda: SpeakStateBusFeeder(bridge, max_latency_samples=True),
    ):
        try:
            fn()
            raise AssertionError("expected ValueError")
        except ValueError:
            pass

    # Latency list is capped to the most recent max_latency_samples entries
    ticks = iter([1.0, 1.01, 2.0, 2.02, 3.0, 3.03, 4.0, 4.04])
    feeder = SpeakStateBusFeeder(bridge, clock=lambda: next(ticks), max_latency_samples=2)

    async def main():
        for i in range(4):
            assert feeder.publish({"type": "vad.speech_start", "seq": i}) is True
        feeder.close()
        await asyncio.wait_for(feeder.run(), timeout=1.0)

    asyncio.run(main())
    assert feeder.handled == 4
    assert len(feeder.latencies_ms) == 2

    # Raising clock never crashes publish() or run()
    def broken_clock():
        raise RuntimeError("clock failed")

    f_bad = SpeakStateBusFeeder(bridge, clock=broken_clock)

    async def main_bad():
        assert f_bad.publish({"type": "vad.speech_start"}) is True
        assert f_bad.publish({"type": "vad.speech_start", "t_enq": 1.0}) is True
        f_bad.close()
        await asyncio.wait_for(f_bad.run(), timeout=1.0)

    asyncio.run(main_bad())
    assert f_bad.handled == 2
    assert f_bad.latencies_ms == []

def test_feeder_sync_bridge_invalid_until_and_simultaneous_stop_preserves_event():
    class SyncBridge:
        def __init__(self):
            self.events = []

        def handle_speak_event(self, ev):
            self.events.append(ev)
            return ev.get("type") == "bargein"

    sb = SyncBridge()
    feeder = SpeakStateBusFeeder(sb)

    async def main():
        # Invalid until rejected eagerly
        try:
            await feeder.run(until="not-an-event")  # type: ignore[arg-type]
            raise AssertionError("expected ValueError")
        except ValueError:
            pass

        # Sync handle_speak_event works without TypeError
        assert feeder.publish({"type": "bargein", "source": "vad"}) is True
        assert feeder.publish({"type": "vad.speech_start"}) is True
        feeder.close()
        await asyncio.wait_for(feeder.run(), timeout=1.0)
        assert feeder.handled == 2 and feeder.interrupts == 1

        # Simultaneous stop + enqueue does not silently drop the dequeued event
        sb2 = SyncBridge()
        f2 = SpeakStateBusFeeder(sb2)
        until = asyncio.Event()
        runner = asyncio.create_task(f2.run(until=until))
        await asyncio.sleep(0)  # let _next_event arm both get_task and stop_task
        until.set()
        f2.publish({"type": "bargein", "source": "simultaneous"})
        await asyncio.wait_for(runner, timeout=1.0)
        # Re-run without until to confirm the event is still in the queue (or was handled)
        if sb2.events:
            assert sb2.events[0]["source"] == "simultaneous"
        else:
            f2.close()
            await asyncio.wait_for(f2.run(), timeout=1.0)
            assert len(sb2.events) == 1 and sb2.events[0]["source"] == "simultaneous"

    asyncio.run(main())


def test_cycle558_feeder_huge_int_overflow_guards():
    class SyncBridge:
        def __init__(self):
            self.events = []

        def handle_speak_event(self, ev):
            self.events.append(ev)
            return False

    # max_latency_samples > sys.maxsize must be rejected eagerly
    try:
        SpeakStateBusFeeder(SyncBridge(), max_latency_samples=10**400)
        raise AssertionError("expected ValueError for huge max_latency_samples")
    except ValueError:
        pass

    async def main():
        # Huge int t_enq or clock must not crash the consumer loop with OverflowError
        sb = SyncBridge()
        feeder = SpeakStateBusFeeder(sb, clock=lambda: 10**400)
        assert feeder.publish({"type": "vad.speech_end", "t_enq": 10**400}) is True
        assert feeder.publish({"type": "vad.speech_start"}) is True
        feeder.close()
        await asyncio.wait_for(feeder.run(), timeout=1.0)
        assert feeder.handled == 2
        assert feeder.latencies_ms == []

    asyncio.run(main())


def test_cycle582_requeued_event_preserves_fifo_order_and_reset_drains_it():
    class SyncBridge:
        def __init__(self):
            self.events = []

        def handle_speak_event(self, ev):
            self.events.append(ev)
            return False

    async def main():
        sb = SyncBridge()
        feeder = SpeakStateBusFeeder(sb)
        # Simulate an event requeued at the head when until won a race with queue.get()
        feeder._requeued.appendleft({"type": "vad.speech_end", "seq": 1})
        feeder.publish({"type": "bargein", "seq": 2})
        feeder.publish({"type": "vad.speech_start", "seq": 3})
        feeder.close()
        await asyncio.wait_for(feeder.run(), timeout=1.0)
        assert [e["seq"] for e in sb.events] == [1, 2, 3]

        # reset() must drain _requeued too and preserve STOP if present
        sb2 = SyncBridge()
        feeder2 = SpeakStateBusFeeder(sb2)
        feeder2._requeued.appendleft({"type": "bargein", "seq": 10})
        feeder2.publish({"type": "vad.speech_end", "seq": 11})
        feeder2.close()
        dropped = feeder2.reset()
        assert dropped == 2
        assert len(feeder2._requeued) == 0
        await asyncio.wait_for(feeder2.run(), timeout=1.0)
        assert sb2.events == []

    asyncio.run(main())


def test_cycle613_reset_watermark_drops_escaped_stale_event_and_skips_stale_latency():
    class SlowBridge:
        def __init__(self):
            self.events = []
            self.started = asyncio.Event()
            self.release = asyncio.Event()

        async def handle_speak_event(self, ev):
            self.events.append(dict(ev))
            if ev.get("tag") == "slow":
                self.started.set()
                await self.release.wait()
            return False

        def reset(self):
            pass

    async def main():
        sb = SlowBridge()
        feeder = SpeakStateBusFeeder(sb)

        # 1. Pre-reset event that escaped queue drain (e.g. already dequeued by get_task) is dropped
        assert feeder.publish({"type": "bargein", "tag": "pre_reset"}) is True
        escaped = feeder.queue.get_nowait()
        feeder.reset(reset_bridge=False)
        # Put the pre-reset event into _requeued to simulate an in-flight get_task handoff after reset()
        feeder._requeued.appendleft(escaped)
        assert feeder.publish({"type": "vad.speech_start", "tag": "fresh"}) is True
        feeder.close()
        await asyncio.wait_for(feeder.run(), timeout=1.0)
        assert [e["tag"] for e in sb.events] == ["fresh"]
        assert "_feeder_gen" not in sb.events[0]
        assert feeder.dropped_on_reset == 1

        # 2. If reset() fires mid-handler, stale pre-reset event does not pollute latencies_ms
        sb2 = SlowBridge()
        feeder2 = SpeakStateBusFeeder(sb2)
        feeder2.publish({"type": "bargein", "tag": "slow"})
        feeder2.close()
        runner = asyncio.create_task(feeder2.run())
        await asyncio.wait_for(sb2.started.wait(), timeout=1.0)
        feeder2.reset(reset_bridge=False)
        sb2.release.set()
        await asyncio.wait_for(runner, timeout=1.0)
        assert feeder2.latencies_ms == []

    asyncio.run(main())


def test_cycle617_mid_handler_reset_skips_stale_interrupt_count():
    class SlowInterruptBridge:
        def __init__(self):
            self.started = asyncio.Event()
            self.release = asyncio.Event()

        async def handle_speak_event(self, ev):
            self.started.set()
            await self.release.wait()
            return True

        def reset(self):
            pass

    async def main():
        sb = SlowInterruptBridge()
        feeder = SpeakStateBusFeeder(sb)
        feeder.publish({"type": "bargein"})
        feeder.close()
        runner = asyncio.create_task(feeder.run())
        await asyncio.wait_for(sb.started.wait(), timeout=1.0)
        feeder.reset(reset_bridge=False)
        sb.release.set()
        await asyncio.wait_for(runner, timeout=1.0)
        assert feeder.handled == 1
        assert feeder.interrupts == 0
        assert feeder.latencies_ms == []

    asyncio.run(main())

def test_cycle637_bounded_queue_backpressure_preserves_stop_and_snapshots_t_enq():
    import pytest

    class MutatingBridge:
        def __init__(self):
            self.events = []

        async def handle_speak_event(self, ev):
            self.events.append(dict(ev))
            ev["t_enq"] = "corrupted"
            return ev.get("type") == "bargein"

    # Invalid max_queue_size rejected
    for bad in (-1, True, False, 1.5, "2", 10**40):
        with pytest.raises(ValueError):
            SpeakStateBusFeeder(MutatingBridge(), max_queue_size=bad)

    async def main():
        t = [10.0]

        def clock():
            v = t[0]
            t[0] += 0.005
            return v

        b = MutatingBridge()
        feeder = SpeakStateBusFeeder(b, clock=clock, max_queue_size=2)
        assert feeder.publish({"type": "vad.speech_start", "tag": "e1"}) is True
        assert feeder.publish({"type": "vad.speech_end", "tag": "e2"}) is True
        # Third publish evicts oldest ("e1") instead of raising QueueFull
        assert feeder.publish({"type": "bargein", "tag": "e3"}) is True
        assert feeder.dropped_overflow == 1
        # close() on full bounded queue evicts oldest non-STOP ("e2") and enqueues STOP
        feeder.close()
        assert feeder.dropped_overflow == 2
        await asyncio.wait_for(feeder.run(), timeout=1.0)
        assert [e["tag"] for e in b.events] == ["e3"]
        assert feeder.handled == 1
        assert feeder.interrupts == 1
        # t_enq was snapshotted before bridge mutated ev["t_enq"]
        assert len(feeder.latencies_ms) == 1
        assert feeder.latencies_ms[0] >= 0.0

        # When bounded queue (size=1) already holds STOP, publish() preserves STOP and returns False
        b2 = MutatingBridge()
        feeder2 = SpeakStateBusFeeder(b2, max_queue_size=1)
        feeder2.close()
        assert feeder2.publish({"type": "bargein", "tag": "after_stop"}) is False
        assert feeder2.dropped_overflow == 1
        await asyncio.wait_for(feeder2.run(), timeout=1.0)
        assert b2.events == []

    asyncio.run(main())


def test_cycle643_close_preserves_front_stop_and_handles_all_stop_queue():
    class RecBridge:
        def __init__(self):
            self.events = []

        async def handle_speak_event(self, ev):
            self.events.append(dict(ev))
            return False

    async def main():
        # Queue size=2: close(), then publish(ev1) -> [STOP, ev1]; second close()
        # must preserve front STOP and evict ev1 rather than displacing STOP behind ev1.
        b = RecBridge()
        feeder = SpeakStateBusFeeder(b, max_queue_size=2)
        feeder.close()
        assert feeder.publish({"type": "bargein", "tag": "after_first_close"}) is True
        feeder.close()
        assert feeder.dropped_overflow == 1
        await asyncio.wait_for(feeder.run(), timeout=1.0)
        assert b.events == []

        # Calling close() again when bounded queue is already full of STOP sentinels is a safe no-op
        b2 = RecBridge()
        feeder2 = SpeakStateBusFeeder(b2, max_queue_size=1)
        feeder2.close()
        feeder2.close()
        assert feeder2.dropped_overflow == 0
        await asyncio.wait_for(feeder2.run(), timeout=1.0)
        assert b2.events == []

    asyncio.run(main())


def test_cycle685_next_event_requeues_completed_get_on_cancel():
    class RecBridge:
        def __init__(self):
            self.events = []

        async def handle_speak_event(self, ev):
            self.events.append(dict(ev))
            return ev.get("type") == "bargein"

    async def main():
        b = RecBridge()
        feeder = SpeakStateBusFeeder(b)
        until = asyncio.Event()

        # Enqueue an item before starting _next_event so get_task completes immediately,
        # then cancel the outer task before it yields back; the dequeued item must be requeued.
        assert feeder.publish({"type": "bargein", "tag": "preserved"}) is True
        task = asyncio.create_task(feeder._next_event(until))
        # Let get_task finish its get() from the queue, then cancel the outer task
        await asyncio.sleep(0)
        if not task.done():
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
        else:
            # If task already returned before cancel, push it back to test cancellation explicitly via monkeypatch
            ev = task.result()
            assert ev is not None and ev["tag"] == "preserved"
            feeder.queue.put_nowait(ev)
            orig_wait = asyncio.wait

            async def cancelling_wait(fs, **kwargs):
                done, pending = await orig_wait(fs, **kwargs)
                raise asyncio.CancelledError()

            asyncio.wait = cancelling_wait  # type: ignore[assignment]
            try:
                try:
                    await feeder._next_event(until)
                except asyncio.CancelledError:
                    pass
            finally:
                asyncio.wait = orig_wait  # type: ignore[assignment]

        # The dequeued bargein event must still be delivered on the next run()
        feeder.close()
        await asyncio.wait_for(feeder.run(), timeout=1.0)
        assert [e["tag"] for e in b.events] == ["preserved"]
        assert feeder.handled == 1 and feeder.interrupts == 1

    asyncio.run(main())

def test_cycle713_feeder_isolates_handler_and_reset_exceptions():
    """Cycle 713: throwing handle_speak_event or reset does not kill the bus feeder loop."""
    import asyncio
    from bus_feeder import SpeakStateBusFeeder

    class FlakyBridge:
        def __init__(self):
            self.seen = []

        async def handle_speak_event(self, ev):
            ev["mutated_by_handler"] = True
            self.seen.append(ev["type"])
            if ev["type"] == "boom":
                raise ValueError("bad event")
            return ev["type"] == "bargein"

        def reset(self):
            raise RuntimeError("bridge reset boom")

    async def run():
        bridge = FlakyBridge()
        feeder = SpeakStateBusFeeder(bridge)
        src_ev = {"type": "boom"}
        feeder.publish(src_ev)
        feeder.publish({"type": "bargein"})
        feeder.close()
        await feeder.run()
        assert "mutated_by_handler" not in src_ev
        assert bridge.seen == ["boom", "bargein"]
        assert feeder.handler_errors == 1
        assert feeder.handled == 1
        assert feeder.interrupts == 1

        feeder.publish({"type": "vad.speech_end"})
        dropped = feeder.reset(reset_bridge=True)
        assert dropped == 1
        assert feeder.reset_errors == 1

    asyncio.run(run())

def test_cycle723_feeder_nested_payload_isolation_and_queue_full_guard():
    """Cycle 723: nested event payloads are isolated across publish/run and QueueFull never crashes publish/close."""
    import asyncio
    from bus_feeder import SpeakStateBusFeeder

    class MutatingBridge:
        def __init__(self):
            self.seen = []

        async def handle_speak_event(self, ev):
            ev["meta"]["tags"].append("handler_mut")
            self.seen.append(ev["meta"]["tags"])
            return False

    async def run():
        bridge = MutatingBridge()
        feeder = SpeakStateBusFeeder(bridge)
        src = {"type": "vad.speech_end", "meta": {"tags": ["orig"]}}
        assert feeder.publish(src) is True
        # Mutating caller dict after publish does not affect queued event
        src["meta"]["tags"].append("caller_mut")
        feeder.close()
        await feeder.run()
        assert bridge.seen == [["orig", "handler_mut"]]
        assert src["meta"]["tags"] == ["orig", "caller_mut"]

        # QueueFull guard if queue unexpectedly raises QueueFull on put_nowait
        class FullQueue:
            def full(self):
                return False

            def put_nowait(self, item):
                raise asyncio.QueueFull()

        feeder2 = SpeakStateBusFeeder(bridge)
        feeder2.queue = FullQueue()
        assert feeder2.publish({"type": "bargein"}) is False
        assert feeder2.dropped_overflow == 1
        feeder2.close()  # does not raise

    asyncio.run(run())


def test_cycle740_feeder_accepts_readonly_mapping_events():
    """Cycle 740: SpeakStateBusFeeder accepts read-only Mapping events and copies nested Mappings."""
    import asyncio
    from types import MappingProxyType
    from bus_feeder import STOP

    async def run():
        seen: list[dict] = []

        class Recorder:
            async def handle_speak_event(self, ev):
                seen.append(ev)
                return False

        feeder = SpeakStateBusFeeder(Recorder())
        ro = MappingProxyType(
            {"type": "vad.speech_end", "meta": MappingProxyType({"source": "mic"})}
        )
        assert feeder.publish(ro) is True
        # Spoofed STOP inside a MappingProxyType is still rejected
        assert feeder.publish(MappingProxyType({"type": STOP["type"]})) is False
        assert feeder.dropped_malformed == 1

        feeder.close()
        await feeder.run()
        assert len(seen) == 1
        assert seen[0]["type"] == "vad.speech_end"
        assert isinstance(seen[0], dict)
        assert isinstance(seen[0]["meta"], dict)
        assert seen[0]["meta"] == {"source": "mic"}

    asyncio.run(run())
