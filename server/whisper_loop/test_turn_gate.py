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
