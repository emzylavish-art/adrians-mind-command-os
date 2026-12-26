"""SpeakModeRouter: one bus subscription, mode switch mid-session drops no bargein."""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

_HERE = Path(__file__).resolve().parent
for p in (_HERE, _HERE.parent / "xai_realtime"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from mode_router import SpeakModeRouter  # noqa: E402
from speak_state_bridge import SpeakStateBridge  # noqa: E402
from adapter import XaiRealtimeAdapter  # noqa: E402


class FakeBridge:
    def __init__(self):
        self.speaking = True
        self.got = []

    async def handle_speak_event(self, ev):
        self.got.append(ev)
        if ev.get("type") == "bargein" and self.speaking:
            self.speaking = False
            return True
        return False


def test_routes_to_active_and_switch_drops_no_bargein():
    async def go():
        emitted, sent = [], []
        pc, wl = FakeBridge(), FakeBridge()
        xai = XaiRealtimeAdapter(emit=lambda e: None)
        r = SpeakModeRouter({"pipecat": pc, "whisper_loop": wl, "xai_realtime": xai},
                            "pipecat", emit=emitted.append, send=sent.append)
        assert emitted == [{"type": "pipeline.mode", "mode": "pipecat"}]
        # switch while pipecat speaks: outgoing mode is cut, new mode announced
        assert await r.handle({"type": "pipeline.mode", "mode": "xai_realtime"}) is False
        assert pc.speaking is False and pc.got[-1]["source"] == "mode_switch"
        assert emitted[-1] == {"type": "pipeline.mode", "mode": "xai_realtime"}
        # xai reply starts, user barges in right after the switch: reaches xai, cancel sent
        xai.on_server_message({"type": "response.output_audio.delta", "delta": "AAA="})
        assert await r.handle({"type": "bargein", "source": "vad"}) is True
        assert sent == [{"type": "response.cancel"}]
        assert len(pc.got) == 1 and wl.got == []
        await r.set_mode("whisper_loop")
        assert await r.handle({"type": "bargein", "source": "vad"}) is True
        assert r.routed == {"pipecat": 1, "whisper_loop": 1, "xai_realtime": 2} and r.switches == 2

        bad_r = SpeakModeRouter({"pipecat": object()}, "pipecat")
        try:
            await bad_r.handle({"type": "bargein"})
            raise AssertionError("expected ValueError")
        except ValueError:
            pass

    asyncio.run(go())


def test_rejects_unknown_mode():
    try:
        SpeakModeRouter({"pipecat": FakeBridge()}, "xai_realtime")
    except ValueError:
        return
    raise AssertionError("expected ValueError")


def test_set_mode_resets_outgoing_target_session_state():
    async def go():
        emitted, sent = [], []
        pc = SpeakStateBridge(emit=lambda e: None, mode="pipecat")
        xai = XaiRealtimeAdapter(emit=lambda e: None)
        r = SpeakModeRouter({"pipecat": pc, "xai_realtime": xai},
                            "pipecat", emit=emitted.append, send=sent.append)
        # Seed speech_end_t on pipecat, then switch to xai_realtime
        await r.handle({"type": "vad.speech_end"})
        assert pc.state.speech_end_t is not None
        await r.set_mode("xai_realtime")
        assert pc.state.speech_end_t is None
        assert pc.state.utterance_id is None

        # Seed speech_end_ms + active utterance on xai_realtime, then switch back
        await r.handle({"type": "vad.speech_end"})
        xai.on_server_message({"type": "response.output_audio.delta", "delta": "AAA="})
        assert xai.utterance_id is not None and xai.speech_end_ms is not None
        cut = await r.set_mode("pipecat")
        assert cut is True
        assert sent == [{"type": "response.cancel"}]
        assert xai.utterance_id is None
        assert xai.speaking_started_at_ms is None
        assert xai.speech_end_ms is None
        assert xai._await_first_audio is False

    asyncio.run(go())


def test_reset_clears_all_targets_and_reannounces_on_reconnect():
    async def go():
        emitted = []
        pc = SpeakStateBridge(emit=lambda e: None, mode="pipecat")
        xai = XaiRealtimeAdapter(emit=lambda e: None)
        r = SpeakModeRouter({"pipecat": pc, "xai_realtime": xai},
                            "pipecat", emit=emitted.append)
        pc.state.utterance_id = "utt-9"
        pc.state.mark_speech_end()
        xai.on_server_message({"type": "input_audio_buffer.speech_stopped"})
        xai.on_server_message({"type": "response.output_audio.delta", "delta": "AAA="})

        r.reset(reannounce=True)
        assert pc.state.utterance_id is None and pc.state.speech_end_t is None
        assert xai.utterance_id is None and xai.speech_end_ms is None
        assert xai._await_first_audio is False and xai.announced is False
        assert r.mode == "pipecat"
        assert emitted == [
            {"type": "pipeline.mode", "mode": "pipecat"},
            {"type": "pipeline.mode", "mode": "pipecat"},
        ]

    asyncio.run(go())


def test_pipeline_mode_event_missing_mode_raises_value_error():
    async def go():
        r = SpeakModeRouter({"pipecat": FakeBridge()}, "pipecat")
        try:
            await r.handle({"type": "pipeline.mode"})
        except ValueError:
            return
        raise AssertionError("expected ValueError")

    asyncio.run(go())


def test_malformed_events_non_dict_adapter_output_and_external_dict_mutation():
    class WeirdAdapter:
        def on_speak_event(self, ev):
            return ["not-a-dict", {"type": "response.cancel"}]

    async def go():
        sent = []
        raw_targets = {"pipecat": FakeBridge(), "xai_realtime": WeirdAdapter()}
        r = SpeakModeRouter(raw_targets, "pipecat", send=sent.append)
        raw_targets["pipecat"] = None  # mutating caller dict must not corrupt router
        for bad in (None, "bargein", [1, 2], 99):
            assert await r.handle(bad) is False  # type: ignore[arg-type]
        await r.set_mode("xai_realtime")
        assert await r.handle({"type": "bargein"}) is True
        assert sent == ["not-a-dict", {"type": "response.cancel"}]

    asyncio.run(go())


def test_concurrent_set_mode_serializes_and_resets_even_on_deliver_error():
    class SlowBridge:
        def __init__(self, fail=False):
            self.fail = fail
            self.resets = 0
            self.calls = 0

        async def handle_speak_event(self, ev):
            self.calls += 1
            await asyncio.sleep(0.01)
            if self.fail:
                raise RuntimeError("boom")
            return True

        def reset(self):
            self.resets += 1

    async def go():
        emitted = []
        pc = SlowBridge()
        wl = SlowBridge()
        xai = SlowBridge()
        r = SpeakModeRouter({"pipecat": pc, "whisper_loop": wl, "xai_realtime": xai},
                            "pipecat", emit=emitted.append)
        await asyncio.gather(r.set_mode("whisper_loop"), r.set_mode("xai_realtime"))
        assert r.mode == emitted[-1]["mode"]
        assert r.switches == 2
        assert pc.resets == 1

        # Failing _deliver still resets outgoing target
        failing = SlowBridge(fail=True)
        other = SlowBridge()
        r2 = SpeakModeRouter({"pipecat": failing, "whisper_loop": other}, "pipecat")
        try:
            await r2.set_mode("whisper_loop")
            raise AssertionError("expected RuntimeError")
        except RuntimeError:
            pass
        assert failing.resets == 1
        assert r2.mode == "pipecat"

        # reset() resets remaining targets even if one target's reset() raises
        class BadReset:
            def reset(self):
                raise RuntimeError("reset fail")

        good = SlowBridge()
        r3 = SpeakModeRouter({"pipecat": BadReset(), "whisper_loop": good}, "pipecat")
        try:
            r3.reset()
            raise AssertionError("expected RuntimeError")
        except RuntimeError:
            pass
        assert good.resets == 1

    asyncio.run(go())


def test_unhashable_mode_invalid_targets_and_generator_adapter():
    class GeneratorAdapter:
        handle_speak_event = None  # non-callable attribute must fall back to on_speak_event

        def on_speak_event(self, ev):
            yield {"type": "response.cancel"}
            yield {"type": "input_audio_buffer.clear"}

    async def go():
        sent = []
        r = SpeakModeRouter(
            {"pipecat": FakeBridge(), "xai_realtime": GeneratorAdapter()},
            "xai_realtime",
            send=sent.append,
        )
        # Generator return value must still detect response.cancel and send all items
        assert await r.handle({"type": "bargein", "source": "vad"}) is True
        assert sent == [{"type": "response.cancel"}, {"type": "input_audio_buffer.clear"}]

        # Unhashable mode raises ValueError (not TypeError)
        for bad_mode in (["pipecat"], {"mode": "pipecat"}):
            try:
                await r.set_mode(bad_mode)  # type: ignore[arg-type]
                raise AssertionError("expected ValueError")
            except ValueError:
                pass
            try:
                await r.handle({"type": "pipeline.mode", "mode": bad_mode})
                raise AssertionError("expected ValueError")
            except ValueError:
                pass

    asyncio.run(go())

    # Eager constructor validation
    for fn in (
        lambda: SpeakModeRouter({"pipecat": None}, "pipecat"),
        lambda: SpeakModeRouter({"pipecat": FakeBridge()}, ["pipecat"]),  # type: ignore[arg-type]
        lambda: SpeakModeRouter({"pipecat": FakeBridge()}, "pipecat", emit=None),  # type: ignore[arg-type]
        lambda: SpeakModeRouter({"pipecat": FakeBridge()}, "pipecat", send="nope"),  # type: ignore[arg-type]
    ):
        try:
            fn()
            raise AssertionError("expected ValueError")
        except ValueError:
            pass

def test_invalid_target_does_not_increment_routed_and_on_speak_event_guards():
    class SingleDictAdapter:
        def on_speak_event(self, ev):
            return {"type": "response.cancel"}

    class AsyncAdapter:
        async def on_speak_event(self, ev):
            return [{"type": "response.cancel"}]

    class BadStrAdapter:
        def on_speak_event(self, ev):
            return "not-a-list"

    class BadIntAdapter:
        def on_speak_event(self, ev):
            return 42

    async def go():
        bad_r = SpeakModeRouter({"pipecat": object()}, "pipecat")
        try:
            await bad_r.handle({"type": "bargein"})
            raise AssertionError("expected ValueError")
        except ValueError:
            pass
        assert bad_r.routed["pipecat"] == 0

        sent = []
        r1 = SpeakModeRouter({"xai_realtime": SingleDictAdapter()}, "xai_realtime", send=sent.append)
        assert await r1.handle({"type": "bargein"}) is True
        assert sent == [{"type": "response.cancel"}]

        sent2 = []
        r2 = SpeakModeRouter({"xai_realtime": AsyncAdapter()}, "xai_realtime", send=sent2.append)
        assert await r2.handle({"type": "bargein"}) is True
        assert sent2 == [{"type": "response.cancel"}]

        for bad_target in (BadStrAdapter(), BadIntAdapter()):
            r_bad = SpeakModeRouter({"xai_realtime": bad_target}, "xai_realtime")
            try:
                await r_bad.handle({"type": "bargein"})
                raise AssertionError("expected ValueError")
            except ValueError:
                pass

    asyncio.run(go())


def test_cycle558_router_rejects_memoryview_return():
    class BadMemoryviewAdapter:
        def on_speak_event(self, ev):
            return memoryview(b"abc")

    class ReleasedMemoryviewAdapter:
        def on_speak_event(self, ev):
            mv = memoryview(bytearray(b"abc"))
            mv.release()
            return mv

    async def go():
        for adapter in (BadMemoryviewAdapter(), ReleasedMemoryviewAdapter()):
            sent = []
            r = SpeakModeRouter({"xai_realtime": adapter}, "xai_realtime", send=sent.append)
            try:
                await r.handle({"type": "bargein"})
                raise AssertionError("expected ValueError for memoryview return")
            except ValueError:
                pass
            assert sent == []

    asyncio.run(go())


def test_cycle582_async_send_awaited_and_handle_serializes_with_set_mode():
    class AsyncSendAdapter:
        def on_speak_event(self, ev):
            return [{"type": "response.cancel"}]

    class SlowSwitchBridge:
        def __init__(self, name, log):
            self.name = name
            self.log = log

        async def handle_speak_event(self, ev):
            self.log.append((self.name, ev.get("type"), ev.get("source")))
            if ev.get("source") == "mode_switch":
                await asyncio.sleep(0.02)
            return ev.get("type") == "bargein"

        def reset(self):
            self.log.append((self.name, "reset", None))

    async def go():
        sent = []

        async def async_send(msg):
            await asyncio.sleep(0)
            sent.append(msg)

        r = SpeakModeRouter({"xai_realtime": AsyncSendAdapter()}, "xai_realtime", send=async_send)
        assert await r.handle({"type": "bargein"}) is True
        assert sent == [{"type": "response.cancel"}]

        log = []
        pc = SlowSwitchBridge("pipecat", log)
        wl = SlowSwitchBridge("whisper_loop", log)
        r2 = SpeakModeRouter({"pipecat": pc, "whisper_loop": wl}, "pipecat")

        switch_task = asyncio.create_task(r2.set_mode("whisper_loop"))
        await asyncio.sleep(0.005)
        # Concurrent handle() while set_mode() is mid-switch must wait and route to whisper_loop
        handle_task = asyncio.create_task(r2.handle({"type": "vad.speech_end"}))
        await asyncio.gather(switch_task, handle_task)
        assert log == [
            ("pipecat", "bargein", "mode_switch"),
            ("pipecat", "reset", None),
            ("whisper_loop", "vad.speech_end", None),
        ]

    asyncio.run(go())


def test_cycle613_reset_watermark_stops_stale_adapter_send_loop():
    class MultiMsgAdapter:
        def on_speak_event(self, ev):
            return [{"type": "response.cancel"}, {"type": "input_audio_buffer.clear"}]

        def reset(self):
            pass

    async def go():
        sent = []
        first_started = asyncio.Event()
        release_first = asyncio.Event()

        async def async_send(msg):
            sent.append(msg)
            if len(sent) == 1:
                first_started.set()
                await release_first.wait()

        r = SpeakModeRouter({"xai_realtime": MultiMsgAdapter()}, "xai_realtime", send=async_send)
        task = asyncio.create_task(r.handle({"type": "bargein"}))
        await asyncio.wait_for(first_started.wait(), timeout=1.0)
        # Client disconnects and resets router while first message is still in flight
        r.reset()
        release_first.set()
        await asyncio.wait_for(task, timeout=1.0)
        # Second pre-reset message must NOT be sent after reset()
        assert sent == [{"type": "response.cancel"}]

    asyncio.run(go())


def test_cycle617_reset_watermark_returns_false_for_stale_handle_speak_event():
    class SlowBridge:
        def __init__(self):
            self.started = asyncio.Event()
            self.release = asyncio.Event()

        async def handle_speak_event(self, ev):
            self.started.set()
            await self.release.wait()
            return True

        def reset(self):
            pass

    async def go():
        b = SlowBridge()
        r = SpeakModeRouter({"pipecat": b}, "pipecat")
        task = asyncio.create_task(r.handle({"type": "bargein"}))
        await asyncio.wait_for(b.started.wait(), timeout=1.0)
        r.reset()
        b.release.set()
        res = await asyncio.wait_for(task, timeout=1.0)
        assert res is False

    asyncio.run(go())

def test_cycle637_async_send_reset_returns_false_and_closes_generator():
    closed = []

    class GenAdapter:
        def on_speak_event(self, ev):
            def gen():
                try:
                    yield {"type": "response.cancel"}
                    yield {"type": "input_audio_buffer.clear"}
                finally:
                    closed.append(True)
            return gen()

        def reset(self):
            pass

    async def go():
        sent = []
        first_started = asyncio.Event()
        release_first = asyncio.Event()

        async def async_send(msg):
            sent.append(msg)
            if len(sent) == 1:
                first_started.set()
                await release_first.wait()

        r = SpeakModeRouter({"xai_realtime": GenAdapter()}, "xai_realtime", send=async_send)
        task = asyncio.create_task(r.handle({"type": "bargein"}))
        await asyncio.wait_for(first_started.wait(), timeout=1.0)
        r.reset()
        release_first.set()
        res = await asyncio.wait_for(task, timeout=1.0)
        assert res is False
        assert sent == [{"type": "response.cancel"}]
        assert closed == [True]

    asyncio.run(go())


def test_cycle643_reset_deduplicates_shared_target_instances():
    class SharedBridge:
        def __init__(self):
            self.resets = 0

        async def handle_speak_event(self, ev):
            return False

        def reset(self):
            self.resets += 1

    shared = SharedBridge()
    other = SharedBridge()
    r = SpeakModeRouter(
        {"pipecat": shared, "whisper_loop": shared, "xai_realtime": other},
        "pipecat",
    )
    r.reset()
    assert shared.resets == 1
    assert other.resets == 1
def test_cycle678_async_on_speak_event_closes_generator_on_concurrent_reset():
    primed_closed = []
    started = asyncio.Event()
    release = asyncio.Event()

    class PrimedAsyncGenAdapter:
        async def on_speak_event(self, ev):
            def gen():
                try:
                    yield {"type": "noop"}
                    yield {"type": "response.cancel"}
                finally:
                    primed_closed.append(True)

            g = gen()
            next(g)  # advance into try block so close() triggers finally
            started.set()
            await release.wait()
            return g

        def reset(self):
            pass

    async def go():
        sent = []
        r = SpeakModeRouter({"xai_realtime": PrimedAsyncGenAdapter()}, "xai_realtime", send=sent.append)
        task = asyncio.create_task(r.handle({"type": "bargein"}))
        await asyncio.wait_for(started.wait(), timeout=1.0)
        r.reset()
        release.set()
        res = await asyncio.wait_for(task, timeout=1.0)
        assert res is False
        assert sent == []
        assert primed_closed == [True]

    asyncio.run(go())


def test_cycle685_mutated_non_callable_emit_and_send_do_not_crash():
    class SimpleAdapter:
        def on_speak_event(self, ev):
            if ev.get("type") == "bargein":
                return [{"type": "response.cancel"}]
            return []

        def reset(self):
            pass

    class SimpleBridge:
        async def handle_speak_event(self, ev):
            return ev.get("type") == "bargein"

        def reset(self):
            pass

    async def go():
        r = SpeakModeRouter(
            {"pipecat": SimpleBridge(), "xai_realtime": SimpleAdapter()},
            "xai_realtime",
        )
        r.emit = None  # type: ignore[assignment]
        r.send = None  # type: ignore[assignment]
        r.announce_mode()
        assert await r.handle({"type": "bargein"}) is True
        assert await r.set_mode("pipecat") is True
        assert r.mode == "pipecat"
        assert r.switches == 1

    asyncio.run(go())

def test_cycle713_router_caps_outbound_msgs_and_copies_events():
    """Cycle 713: runaway on_speak_event generator is bounded & closed, and caller event is not mutated."""
    import asyncio
    from mode_router import SpeakModeRouter, _MAX_OUTBOUND_MSGS_PER_EVENT

    closed = [False]

    class RunawayAdapter:
        def on_speak_event(self, ev):
            ev["mutated"] = True

            def gen():
                try:
                    for i in range(_MAX_OUTBOUND_MSGS_PER_EVENT + 50):
                        yield {"type": "noop", "i": i}
                finally:
                    closed[0] = True

            return gen()

    async def run():
        sent = []
        router = SpeakModeRouter(
            targets={"xai_realtime": RunawayAdapter()},
            mode="xai_realtime",
            send=sent.append,
        )
        caller_ev = {"type": "bargein"}
        res = await router.handle(caller_ev)
        assert res is False
        assert "mutated" not in caller_ev
        assert len(sent) == _MAX_OUTBOUND_MSGS_PER_EVENT
        assert closed[0] is True
        assert router.truncated_deliveries == 1

    asyncio.run(run())

def test_cycle723_router_nested_payload_isolation_cancel_check_close_and_reset_masking():
    """Cycle 723: nested event/msg copies isolate mutations, throwing close() is safe, and reset errors do not mask deliver errors."""
    import asyncio
    from mode_router import SpeakModeRouter

    class MutatingAdapter:
        def __init__(self):
            self.msg = {"type": "response.cancel", "meta": {"tags": ["a"]}}

        def on_speak_event(self, ev):
            ev["nested"]["items"].append("mutated_by_adapter")

            class ThrowingCloseIter:
                def __init__(self, msg):
                    self._items = iter([msg])
                    self.closed = False

                def __iter__(self):
                    return self

                def __next__(self):
                    return next(self._items)

                def close(self):
                    self.closed = True
                    raise RuntimeError("close boom")

            self.last_iter = ThrowingCloseIter(self.msg)
            return self.last_iter

    async def run():
        adapter = MutatingAdapter()

        def mutating_send(m):
            m["type"] = "hijacked"
            m["meta"]["tags"].append("mutated_by_send")

        router = SpeakModeRouter(
            targets={"xai_realtime": adapter},
            mode="xai_realtime",
            send=mutating_send,
        )
        caller_ev = {"type": "bargein", "nested": {"items": ["orig"]}}
        res = await router.handle(caller_ev)
        # response.cancel was detected BEFORE mutating_send altered the copy,
        # and throwing generator close() did not crash delivery.
        assert res is True
        assert adapter.last_iter.closed is True
        assert caller_ev["nested"]["items"] == ["orig"]
        assert adapter.msg["type"] == "response.cancel"
        assert adapter.msg["meta"]["tags"] == ["a"]

        # Failing _deliver + failing old_target.reset() preserves _deliver's original exception
        class DoubleBoom:
            async def handle_speak_event(self, ev):
                raise ValueError("primary deliver error")

            def reset(self):
                raise RuntimeError("secondary reset error")

        class GoodTarget:
            async def handle_speak_event(self, ev):
                return False

        r2 = SpeakModeRouter(
            targets={"pipecat": DoubleBoom(), "whisper_loop": GoodTarget()},
            mode="pipecat",
        )
        try:
            await r2.set_mode("whisper_loop")
            raise AssertionError("expected ValueError")
        except ValueError as exc:
            assert "primary deliver error" in str(exc)
        assert r2.reset_errors == 1
        assert r2.mode == "pipecat"

    asyncio.run(run())


def test_cycle740_router_accepts_readonly_mappings_for_targets_events_and_outbound():
    """Cycle 740: SpeakModeRouter accepts Mapping targets, Mapping events, and single Mapping outbound messages."""
    import asyncio
    from types import MappingProxyType

    async def run():
        sent: list[dict] = []

        class MappingAdapter:
            def on_speak_event(self, ev):
                return MappingProxyType({"type": "response.cancel", "meta": MappingProxyType({"k": 1})})

        targets = MappingProxyType({"xai_realtime": MappingAdapter()})
        router = SpeakModeRouter(targets=targets, mode="xai_realtime", send=sent.append)
        cancelled = await router.handle(MappingProxyType({"type": "bargein"}))
        assert cancelled is True
        assert sent == [{"type": "response.cancel", "meta": {"k": 1}}]
        assert isinstance(sent[0], dict)
        assert isinstance(sent[0]["meta"], dict)

    asyncio.run(run())
