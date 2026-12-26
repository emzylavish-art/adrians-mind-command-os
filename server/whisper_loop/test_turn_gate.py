"""TurnGate hold/merge/release logic with a capture sink (no models)."""
import asyncio
import sys
from pathlib import Path

_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))

from pipecat.frames.frames import TranscriptionFrame, VADUserStartedSpeakingFrame  # noqa: E402
from pipecat.processors.frame_processor import FrameDirection  # noqa: E402

from turn_gate import TurnGate  # noqa: E402

D = FrameDirection.DOWNSTREAM


def _gate(ms):
    g = TurnGate(grace_ms=ms)
    out = []

    async def push(frame, direction=D):
        out.append(frame)
    g.push_frame = push
    return g, out


def _tf(t):
    return TranscriptionFrame(text=t, user_id="u", timestamp="")


def test_release_after_quiet_grace(monkeypatch):
    async def run():
        g, out = _gate(50)
        monkeypatch.setattr(FrameProcessorBase, "process_frame", _noop)
        await g.process_frame(_tf("hello there"), D)
        assert out == []
        await asyncio.sleep(0.1)
        assert [f.text for f in out] == ["hello there"] and g.released == 1
    asyncio.run(run())


def test_merge_when_speech_resumes(monkeypatch):
    async def run():
        g, out = _gate(50)
        monkeypatch.setattr(FrameProcessorBase, "process_frame", _noop)
        await g.process_frame(_tf("and so my fellow Americans."), D)
        await g.process_frame(VADUserStartedSpeakingFrame(), D)
        await asyncio.sleep(0.1)                       # grace passes, but speech resumed
        assert not any(isinstance(f, TranscriptionFrame) for f in out)
        from pipecat.frames.frames import VADUserStoppedSpeakingFrame
        await g.process_frame(VADUserStoppedSpeakingFrame(), D)
        await g.process_frame(_tf("Ask not!"), D)
        await asyncio.sleep(0.1)
        texts = [f.text for f in out if isinstance(f, TranscriptionFrame)]
        assert texts == ["and so my fellow Americans. Ask not!"] and g.merged_turns == 1
    asyncio.run(run())


from pipecat.processors.frame_processor import FrameProcessor as FrameProcessorBase  # noqa: E402


async def _noop(self, frame, direction):
    return None


def test_final_arriving_while_user_speaking_is_held(monkeypatch):
    from pipecat.frames.frames import VADUserStoppedSpeakingFrame

    async def run():
        g, out = _gate(50)
        monkeypatch.setattr(FrameProcessorBase, "process_frame", _noop)
        await g.process_frame(VADUserStartedSpeakingFrame(), D)   # resumed before STT done
        await g.process_frame(_tf("and so"), D)
        await asyncio.sleep(0.1)
        assert not any(isinstance(f, TranscriptionFrame) for f in out)
        await g.process_frame(VADUserStoppedSpeakingFrame(), D)
        await g.process_frame(_tf("my fellow Americans"), D)
        await asyncio.sleep(0.1)
        assert [f.text for f in out if isinstance(f, TranscriptionFrame)] == ["and so my fellow Americans"]
    asyncio.run(run())


def test_cancel_mode_releases_at_once_then_revokes_on_resume(monkeypatch):
    from pipecat.frames.frames import InterruptionFrame, VADUserStoppedSpeakingFrame

    async def run():
        g = TurnGate(grace_ms=300, mode="cancel")
        out = []

        async def push(frame, direction=D):
            out.append(frame)
        g.push_frame = push
        monkeypatch.setattr(FrameProcessorBase, "process_frame", _noop)
        await g.process_frame(_tf("and so my fellow Americans."), D)
        assert [f.text for f in out if isinstance(f, TranscriptionFrame)] == ["and so my fellow Americans."]
        await g.process_frame(VADUserStartedSpeakingFrame(), D)      # resumes inside grace
        assert any(isinstance(f, InterruptionFrame) for f in out) and g.cancelled_replies == 1
        await g.process_frame(VADUserStoppedSpeakingFrame(), D)
        await g.process_frame(_tf("Ask not!"), D)
        texts = [f.text for f in out if isinstance(f, TranscriptionFrame)]
        assert texts[-1] == "and so my fellow Americans. Ask not!"
    asyncio.run(run())


def test_cancel_mode_revoke_window_independent_of_grace(monkeypatch):
    from pipecat.frames.frames import InterruptionFrame

    async def run():
        for revoke, expect in ((None, 0), (200, 1)):
            g = TurnGate(grace_ms=20, mode="cancel", revoke_ms=revoke)
            out = []

            async def push(frame, direction=D):
                out.append(frame)
            g.push_frame = push
            monkeypatch.setattr(FrameProcessorBase, "process_frame", _noop)
            await g.process_frame(_tf("and so"), D)
            await asyncio.sleep(0.08)                              # past grace, inside revoke
            await g.process_frame(VADUserStartedSpeakingFrame(), D)
            assert g.cancelled_replies == expect
            assert any(isinstance(f, InterruptionFrame) for f in out) == bool(expect)
    asyncio.run(run())


def test_turn_gate_reset_and_disconnect_interruption(monkeypatch):
    from pipecat.frames.frames import InterruptionFrame, VADUserStoppedSpeakingFrame

    async def run():
        monkeypatch.setattr(FrameProcessorBase, "process_frame", _noop)
        disc = InterruptionFrame()
        disc.metadata["source"] = "disconnect"

        # Hold mode: disconnect cancels pending timer -> 0 phantom release and 0 fast-reconnect bleed
        g_hold, out_hold = _gate(60)
        await g_hold.process_frame(_tf("session one secret."), D)
        await g_hold.process_frame(disc, D)
        await asyncio.sleep(0.11)
        assert not any(isinstance(f, TranscriptionFrame) for f in out_hold)
        assert g_hold.released == 0 and g_hold._held == [] and g_hold._speaking is False

        await g_hold.process_frame(VADUserStartedSpeakingFrame(), D)
        await g_hold.process_frame(VADUserStoppedSpeakingFrame(), D)
        await g_hold.process_frame(_tf("hello world."), D)
        await asyncio.sleep(0.11)
        assert [f.text for f in out_hold if isinstance(f, TranscriptionFrame)] == ["hello world."]

        # Cancel mode: disconnect clears _sent so fast reconnect within revoke_ms cannot merge Session 1
        g_cancel = TurnGate(grace_ms=250, mode="cancel")
        out_cancel = []

        async def push_c(frame, direction=D):
            out_cancel.append(frame)

        g_cancel.push_frame = push_c
        await g_cancel.process_frame(_tf("session one secret."), D)
        out_cancel.clear()
        await g_cancel.process_frame(disc, D)
        await g_cancel.process_frame(VADUserStartedSpeakingFrame(), D)
        await g_cancel.process_frame(VADUserStoppedSpeakingFrame(), D)
        await g_cancel.process_frame(_tf("hello world."), D)
        assert [f.text for f in out_cancel if isinstance(f, TranscriptionFrame)] == ["hello world."]
        assert g_cancel.cancelled_replies == 0

        # Non-disconnect InterruptionFrame preserves held text (normal barge-in)
        g_barge, out_barge = _gate(60)
        await g_barge.process_frame(_tf("keep me"), D)
        await g_barge.process_frame(InterruptionFrame(), D)
        await asyncio.sleep(0.11)
        assert [f.text for f in out_barge if isinstance(f, TranscriptionFrame)] == ["keep me"]

    asyncio.run(run())


def test_turn_gate_sanitizes_config_and_ignores_blank_finals(monkeypatch):
    async def run():
        monkeypatch.setattr(FrameProcessorBase, "process_frame", _noop)
        g = TurnGate(grace_ms=float("nan"), mode="  UNKNOWN  ", revoke_ms=-50.0)
        assert g.grace_ms == 0.0
        assert g.mode == "hold"
        assert g.revoke_ms == 0.0

        g2 = TurnGate(grace_ms=30, mode=" CANCEL ", revoke_ms=float("inf"))
        assert g2.mode == "cancel"
        assert g2.revoke_ms == 30.0
        out = []

        async def push(frame, direction=D):
            out.append(frame)

        g2.push_frame = push

        await g2.process_frame(_tf("   "), D)
        await g2.process_frame(_tf(""), D)
        assert out == [] and g2.released == 0 and g2.merged_turns == 0

        await g2.process_frame(_tf("  hello world  "), D)
        texts = [f.text for f in out if isinstance(f, TranscriptionFrame)]
        assert texts == ["hello world"] and g2.released == 1 and g2.merged_turns == 0

        # Non-finite or backwards _sent_t must not falsely revoke
        g2._sent_t = asyncio.get_running_loop().time() + 10.0
        await g2.process_frame(VADUserStartedSpeakingFrame(), D)
        assert g2.cancelled_replies == 0

    asyncio.run(run())


def test_turn_gate_handles_non_dict_interruption_metadata(monkeypatch):
    from pipecat.frames.frames import InterruptionFrame

    async def run():
        monkeypatch.setattr(FrameProcessorBase, "process_frame", _noop)
        g = TurnGate(grace_ms=50, mode="hold")
        out = []

        async def push(frame, direction=D):
            out.append(frame)

        g.push_frame = push
        await g.process_frame(_tf("keep me"), D)
        assert g._held == ["keep me"]

        bad = InterruptionFrame()
        bad.metadata = "not-a-dict"  # type: ignore[assignment]
        await g.process_frame(bad, D)
        assert g._held == ["keep me"]
        assert any(isinstance(f, InterruptionFrame) for f in out)

        disc = InterruptionFrame()
        disc.metadata = {"source": "disconnect"}
        await g.process_frame(disc, D)
        assert g._held == []

    asyncio.run(run())
def test_cycle555_turn_gate_huge_int_and_upper_bound_guards():
    g = TurnGate(grace_ms=10**400, mode="hold", revoke_ms=10**400)
    assert g.grace_ms == 0.0
    assert g.revoke_ms == 0.0

    g2 = TurnGate(grace_ms=1e300, mode="cancel", revoke_ms=1e300)
    assert g2.grace_ms == 60_000.0
    assert g2.revoke_ms == 60_000.0

    g3 = TurnGate(grace_ms=True, mode="hold", revoke_ms=False)  # type: ignore[arg-type]
    assert g3.grace_ms == 0.0
    assert g3.revoke_ms == 0.0
def test_cycle583_max_events_bound_speaking_guard_and_cancel_end_teardown(monkeypatch):
    import pytest
    from pipecat.frames.frames import CancelFrame, EndFrame

    with pytest.raises(ValueError):
        TurnGate(grace_ms=50, max_events=0)
    with pytest.raises(ValueError):
        TurnGate(grace_ms=50, max_events=True)

    async def run():
        g = TurnGate(grace_ms=80, max_events=3)
        out = []

        async def push(frame, direction=D):
            out.append(frame)

        g.push_frame = push
        monkeypatch.setattr(FrameProcessorBase, "process_frame", _noop)
        for i in range(6):
            await g.process_frame(VADUserStartedSpeakingFrame(), D)
        assert len(g.events) == 3

        # _release_after must not flush if _speaking is True when timer wakes
        g.reset()
        out.clear()
        g._held = ["still speaking"]
        g._speaking = True
        g.grace_ms = 5.0
        await g._release_after(D)
        assert out == []
        assert g._held == ["still speaking"]

        # CancelFrame and EndFrame cancel pending hold timer
        g.reset()
        out.clear()
        g.grace_ms = 200.0
        await g.process_frame(_tf("pending before cancel"), D)
        assert g._timer is not None and not g._timer.done()
        await g.process_frame(CancelFrame(), D)
        assert g._timer is None
        assert any(isinstance(f, CancelFrame) for f in out)

        g.reset()
        out.clear()
        await g.process_frame(_tf("pending before end"), D)
        assert g._timer is not None and not g._timer.done()
        await g.process_frame(EndFrame(), D)
        assert g._timer is None
        assert any(isinstance(f, EndFrame) for f in out)

    asyncio.run(run())


def test_cycle613_cancel_end_and_cleanup_reset_turn_gate_state(monkeypatch):
    from pipecat.frames.frames import CancelFrame, EndFrame

    async def run():
        monkeypatch.setattr(FrameProcessorBase, "process_frame", _noop)
        g = TurnGate(grace_ms=80, mode="cancel", revoke_ms=200)
        out = []

        async def push(frame, direction=D):
            out.append(frame)

        g.push_frame = push

        # Release a turn in cancel mode (populates _sent), start speaking and hold a second fragment
        await g.process_frame(TranscriptionFrame(text="stale sent", user_id="u1", timestamp=""), D)
        assert g._sent == ["stale sent"]
        await g.process_frame(VADUserStartedSpeakingFrame(), D)
        assert g._speaking is True and g._held == ["stale sent"]

        # CancelFrame must clear _held, _sent, _user_id, _speaking so the next session starts clean
        await g.process_frame(CancelFrame(), D)
        assert g._held == [] and g._sent == [] and g._speaking is False and g._user_id == ""

        out.clear()
        await g.process_frame(TranscriptionFrame(text="fresh turn", user_id="u2", timestamp=""), D)
        texts = [f.text for f in out if isinstance(f, TranscriptionFrame)]
        assert texts == ["fresh turn"]

        # EndFrame and cleanup() also reset per-session state
        await g.process_frame(VADUserStartedSpeakingFrame(), D)
        await g.process_frame(_tf("before end"), D)
        assert g._held
        await g.process_frame(EndFrame(), D)
        assert g._held == [] and g._sent == [] and g._speaking is False

        await g.process_frame(VADUserStartedSpeakingFrame(), D)
        await g.process_frame(_tf("before cleanup"), D)
        assert g._held
        await g.cleanup()
        assert g._held == [] and g._sent == [] and g._speaking is False

    asyncio.run(run())

def test_cycle616_turn_gate_propagates_vs_turn_src_id_and_clears_on_reset(monkeypatch):
    from pipecat.frames.frames import CancelFrame, VADUserStoppedSpeakingFrame

    async def run():
        monkeypatch.setattr(FrameProcessorBase, "process_frame", _noop)
        g = TurnGate(grace_ms=40, mode="cancel", revoke_ms=200)
        out = []

        async def push(frame, direction=D):
            out.append(frame)

        g.push_frame = push

        # Single final propagates explicit vs_turn_src_id instead of losing it on re-emitted frame
        tf1 = TranscriptionFrame(text="hello", user_id="u1", timestamp="")
        tf1.metadata["vs_turn_src_id"] = 42
        await g.process_frame(tf1, D)
        emitted = [f for f in out if isinstance(f, TranscriptionFrame)]
        assert len(emitted) == 1
        assert emitted[0].metadata.get("vs_turn_src_id") == 42

        # Revoke within window + merge newer fragment keeps max(vs_turn_src_id)
        out.clear()
        await g.process_frame(VADUserStartedSpeakingFrame(), D)
        tf2 = TranscriptionFrame(text="world", user_id="u1", timestamp="")
        tf2.metadata["vs_turn_src_id"] = 77
        await g.process_frame(tf2, D)
        await g.process_frame(VADUserStoppedSpeakingFrame(), D)
        await asyncio.sleep(0.08)
        emitted2 = [f for f in out if isinstance(f, TranscriptionFrame)]
        assert len(emitted2) == 1
        assert emitted2[0].text == "hello world"
        assert emitted2[0].metadata.get("vs_turn_src_id") == 77

        # CancelFrame clears held/sent src_id state so next session starts clean
        await g.process_frame(VADUserStartedSpeakingFrame(), D)
        tf3 = TranscriptionFrame(text="abandoned", user_id="u1", timestamp="")
        tf3.metadata["vs_turn_src_id"] = 999
        await g.process_frame(tf3, D)
        await g.process_frame(CancelFrame(), D)
        assert g._held_src_id is None and g._sent_src_id is None

    asyncio.run(run())


def test_cycle641_turn_gate_vad_direction_and_revoke_reentrancy(monkeypatch):
    from pipecat.frames.frames import InterruptionFrame, VADUserStoppedSpeakingFrame

    async def run():
        monkeypatch.setattr(FrameProcessorBase, "process_frame", _noop)
        g = TurnGate(grace_ms=50, mode="cancel", revoke_ms=500)
        out = []
        interleaved_done = False

        async def push(frame, direction=D):
            nonlocal interleaved_done
            out.append(frame)
            # Simulate a concurrent disconnect reset interleaving while InterruptionFrame is pushed
            if isinstance(frame, InterruptionFrame) and not interleaved_done:
                interleaved_done = True
                assert g._sent == []
                assert g._held == ["first part"]
                g.reset()

        g.push_frame = push

        await g.process_frame(_tf("first part"), D)
        assert g.released == 1 and g._sent == ["first part"]

        # Upstream VAD frames must not flip _speaking or trigger revocation
        await g.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.UPSTREAM)
        assert g._speaking is False and g.cancelled_replies == 0 and g._sent == ["first part"]
        await g.process_frame(VADUserStoppedSpeakingFrame(), FrameDirection.UPSTREAM)
        assert g._timer is None

        # Downstream VAD start revokes and commits state before awaiting push_frame;
        # reset() during push_frame must leave _held/_sent clean (not resurrected).
        await g.process_frame(VADUserStartedSpeakingFrame(), D)
        assert interleaved_done is True
        assert g.cancelled_replies == 1
        assert g._held == [] and g._sent == []

    asyncio.run(run())


def test_cycle679_turn_gate_mode_switch_reset_and_stale_timer_gen(monkeypatch):
    """Cycle 679: InterruptionFrame(source='mode_switch') resets held/sent state, and stale _release_after timers never flush after reset()."""
    from pipecat.frames.frames import InterruptionFrame

    async def run():
        monkeypatch.setattr(FrameProcessorBase, "process_frame", _noop)
        g = TurnGate(grace_ms=40, mode="hold")
        out = []

        async def push(frame, direction=D):
            out.append(frame)

        g.push_frame = push

        await g.process_frame(_tf("held before switch"), D)
        assert g._held == ["held before switch"]
        assert g._timer is not None

        sw = InterruptionFrame()
        sw.metadata["source"] = "mode_switch"
        await g.process_frame(sw, D)
        assert g._held == []
        assert g._sent == []
        assert g._timer is None

        # Simulate a stale _release_after coroutine with an old _reset_gen waking after a new turn is held
        stale_gen = g._reset_gen
        g.reset()
        g._held = ["fresh turn"]
        g.grace_ms = 0
        await g._release_after(D, stale_gen)
        # Must NOT have flushed the fresh turn because stale_gen != g._reset_gen
        assert g._held == ["fresh turn"]
        assert g.released == 0
        assert not any(isinstance(f, TranscriptionFrame) for f in out)

    asyncio.run(run())


def test_cycle716_turn_gate_bounds_and_timer_error_isolation(monkeypatch):
    from turn_gate import _MAX_EVENT_TEXT_CHARS, _MAX_EVENTS_CAP, _MAX_HELD_ITEMS, _MAX_TEXT_CHARS, _MAX_USER_ID_CHARS

    async def run():
        monkeypatch.setattr(FrameProcessorBase, "process_frame", _noop)
        g = TurnGate(grace_ms=10, mode="hold", max_events=999_999)
        assert g.max_events == _MAX_EVENTS_CAP

        out = []
        async def push(frame, direction=D):
            out.append(frame)
        g.push_frame = push

        # Hold while speaking, push > _MAX_HELD_ITEMS oversized frames + oversized user_id
        g._speaking = True
        big_text = "x" * (_MAX_TEXT_CHARS + 500)
        big_uid = "u" * (_MAX_USER_ID_CHARS + 100)
        for i in range(_MAX_HELD_ITEMS + 10):
            tf = TranscriptionFrame(text=f"{i} " + big_text, user_id=big_uid, timestamp="2026-01-01T00:00:00Z")
            await g.process_frame(tf, D)

        assert len(g._held) == _MAX_HELD_ITEMS
        assert len(g._user_id) == _MAX_USER_ID_CHARS
        assert all(len(ev[1]) <= len("TranscriptionFrame:DOWNSTREAM:") + _MAX_EVENT_TEXT_CHARS for ev in g.events)

        # Flush clamps joined text to _MAX_TEXT_CHARS
        g._speaking = False
        await g._flush(D)
        flushed = [f for f in out if isinstance(f, TranscriptionFrame)]
        assert len(flushed) == 1
        assert len(flushed[0].text) <= _MAX_TEXT_CHARS

        # Background timer task isolates push_frame exceptions and increments errors
        async def boom_push(frame, direction=D):
            raise RuntimeError("downstream boom")
        g.push_frame = boom_push
        g.grace_ms = 0
        g._held = ["hello"]
        await g._release_after(D, g._reset_gen)
        assert g.errors == 1

    asyncio.run(run())


def test_cycle726_turn_gate_bounds_mapping_and_control_char_user_id(monkeypatch):
    """Cycle 726: _valid_src_id bounds <= sys.maxsize; Mapping metadata supported for TURN_SRC_KEY
    and disconnect/mode_switch; control-char user_id is rejected."""
    import sys
    from types import MappingProxyType
    from pipecat.frames.frames import InterruptionFrame
    from pipecat.processors.frame_processor import FrameProcessor as FrameProcessorBase
    from turn_gate import TURN_SRC_KEY, _valid_src_id

    assert _valid_src_id(1) == 1
    assert _valid_src_id(sys.maxsize) == sys.maxsize
    assert _valid_src_id(sys.maxsize + 1) is None
    assert _valid_src_id(1e100) is None
    assert _valid_src_id(0) is None
    assert _valid_src_id(True) is None

    async def _noop(self, frame, direction):
        return None

    async def run():
        monkeypatch.setattr(FrameProcessorBase, "process_frame", _noop)
        g = TurnGate(grace_ms=10, mode="hold")
        out = []

        async def push(frame, direction=D):
            out.append(frame)

        g.push_frame = push
        g._speaking = True

        # Clean user_id captured; MappingProxyType TURN_SRC_KEY extracted
        tf1 = TranscriptionFrame(text="hello", user_id="alice", timestamp="2026-01-01T00:00:00Z")
        tf1.id = sys.maxsize + 99  # oversized fallback id ignored
        tf1.metadata = MappingProxyType({TURN_SRC_KEY: 77})
        await g.process_frame(tf1, D)
        assert g._user_id == "alice"
        assert g._held_src_id == 77

        # Control-char user_id must not overwrite clean user_id
        tf2 = TranscriptionFrame(text="world", user_id="evil\x00\r\n", timestamp="2026-01-01T00:00:00Z")
        tf2.id = 88
        await g.process_frame(tf2, D)
        assert g._user_id == "alice"
        assert g._held_src_id == 88

        # MappingProxyType disconnect InterruptionFrame resets held state
        intr = InterruptionFrame()
        intr.metadata = MappingProxyType({"source": "disconnect"})
        await g.process_frame(intr, D)
        assert g._held == []
        assert g._held_src_id is None
        assert g._user_id == ""

    asyncio.run(run())


def test_cycle742_valid_src_id_handles_huge_int_without_overflow():
    import sys
    from turn_gate import _valid_src_id

    assert _valid_src_id(10**400) is None
    assert _valid_src_id(-(10**400)) is None
    assert _valid_src_id(sys.maxsize + 1) is None
    assert _valid_src_id(sys.maxsize) == sys.maxsize
    assert _valid_src_id(1) == 1
    assert _valid_src_id(float("inf")) is None
    assert _valid_src_id(float("nan")) is None
    assert _valid_src_id(True) is None
