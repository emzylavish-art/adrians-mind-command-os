"""Real Piper TTS in a running pipeline: speaks audio frames, stops on bargein (skips if absent)."""

from __future__ import annotations

import asyncio
import sys
import time
from pathlib import Path

import pytest

_HERE = Path(__file__).resolve().parent
for p in (_HERE, _HERE.parent / "speak_state"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

pytest.importorskip("piper")

from pipecat.frames.frames import Frame, TextFrame, TTSAudioRawFrame  # noqa: E402
from pipecat.pipeline.pipeline import Pipeline  # noqa: E402
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor  # noqa: E402
from pipecat.tests.utils import SleepFrame, run_test  # noqa: E402

from bus_feeder import SpeakStateBusFeeder  # noqa: E402
from echo_cancel import PlaybackRef  # noqa: E402
from piper_tts import PiperTTS, voice_available  # noqa: E402
from speak_state_bridge import SpeakStateBridge  # noqa: E402

pytestmark = pytest.mark.skipif(not voice_available(), reason="Piper voice not downloaded")


def test_piper_speaks_then_bargein_stops_it():
    async def go():
        tts = PiperTTS(pace=True)
        bridge = SpeakStateBridge(emit=lambda e: None, mode="whisper_loop")
        feeder = SpeakStateBusFeeder(bridge)

        async def scenario():
            for _ in range(3000):
                if tts.chunks_pushed > 3:
                    break
                await asyncio.sleep(0.001)
            feeder.publish({"type": "bargein", "source": "test"})
            await asyncio.sleep(0.1)
            feeder.close()

        down, _ = (await asyncio.gather(
            run_test(Pipeline([tts, bridge]), frames_to_send=[TextFrame(text="This sentence is long enough to be interrupted halfway through."), SleepFrame(sleep=0.6)]),
            feeder.run(), scenario()))[0]
        return tts, down

    tts, down = asyncio.run(go())
    audio = [f for f in down if isinstance(f, TTSAudioRawFrame)]
    assert audio and tts.speaking is False
    assert len(audio) < 100  # cut well before the full sentence (~3 s = 150 chunks)


def test_piper_paced_chunks_contiguous_in_playback_ref():
    """Absolute chunk scheduling keeps PlaybackRef free of per-chunk zero micro-gaps at 1.0x rate."""
    class _RefTap(FrameProcessor):
        def __init__(self, ref: PlaybackRef):
            super().__init__()
            self.ref = ref

        async def process_frame(self, frame: Frame, direction: FrameDirection):
            await super().process_frame(frame, direction)
            if isinstance(frame, TTSAudioRawFrame):
                self.ref.write(frame.audio, frame.sample_rate)
            await self.push_frame(frame, direction)

    async def go():
        ref = PlaybackRef(keep_s=10.0)
        tts = PiperTTS(pace=True)
        t0 = time.perf_counter()
        await run_test(
            Pipeline([tts, _RefTap(ref)]),
            frames_to_send=[TextFrame(text="This single sentence verifies contiguous paced playback."), SleepFrame(sleep=0.05)],
        )
        return ref, time.perf_counter() - t0

    ref, elapsed = asyncio.run(go())
    assert len(ref.segs) >= 30
    gaps_ms = [
        (s1 - (s0 + len(x0) / 16000.0)) * 1000.0
        for (s0, x0), (s1, x1) in zip(ref.segs, ref.segs[1:])
    ]
    audio_s = sum(len(x) for _, x in ref.segs) / 16000.0
    assert max(gaps_ms) <= 0.01, f"unexpected PlaybackRef micro-gap: max={max(gaps_ms):.3f} ms"
    assert elapsed >= audio_s * 0.9, f"paced TTS burst-dumped: elapsed={elapsed:.3f}s < audio={audio_s:.3f}s"


def test_piper_reset_aborts_inflight_synthesis_and_drops_stale_turn():
    from piper_tts import TURN_SRC_KEY

    async def go():
        tts = PiperTTS(pace=True)

        async def trigger_reset():
            for _ in range(3000):
                if tts.chunks_pushed > 2:
                    break
                await asyncio.sleep(0.001)
            tts.reset(cut_below_id=500)

        stale = TextFrame(text="Stale pre-disconnect reply should be dropped.")
        stale.metadata[TURN_SRC_KEY] = 100
        fresh = TextFrame(text="Fresh reply after reconnect.")
        fresh.metadata[TURN_SRC_KEY] = 900

        down, _ = (await asyncio.gather(
            run_test(
                Pipeline([tts]),
                frames_to_send=[
                    TextFrame(text="This first sentence is long enough to be aborted mid-synthesis."),
                    SleepFrame(sleep=0.15),
                    stale,
                    fresh,
                    SleepFrame(sleep=0.1),
                ],
            ),
            trigger_reset(),
        ))[0]
        return tts, down

    tts, down = asyncio.run(go())
    audio = [f for f in down if isinstance(f, TTSAudioRawFrame)]
    assert tts.speaking is False
    assert tts.dropped_replies == 1
    assert any(f.metadata.get(TURN_SRC_KEY) == 900 for f in audio), "post-reset reply did not synthesize"
    assert not any(f.metadata.get(TURN_SRC_KEY) == 100 for f in audio), "stale pre-cut reply leaked"


def test_piper_drops_stale_pre_vad_reply_on_vad_user_started_speaking():
    """A stale TextFrame queued behind VADUserStartedSpeakingFrame (pre-TTS window where
    BotSpeechMonitor.speaking is still False) must be dropped without emitting TTSStartedFrame
    or audio, while a fresh post-VAD turn synthesizes normally."""
    from pipecat.frames.frames import TTSStartedFrame, VADUserStartedSpeakingFrame
    from piper_tts import TURN_SRC_KEY

    vad_start = VADUserStartedSpeakingFrame()
    stale = TextFrame(text="Stale pre-VAD reply must not speak over user.")
    stale.metadata[TURN_SRC_KEY] = vad_start.id - 1
    fresh = TextFrame(text="Fresh reply after user finished.")
    fresh.metadata[TURN_SRC_KEY] = vad_start.id + 10

    tts = PiperTTS(pace=False)
    down, _ = asyncio.run(
        run_test(Pipeline([tts]), frames_to_send=[vad_start, stale, fresh, SleepFrame(sleep=0.1)])
    )
    started = [f for f in down if isinstance(f, TTSStartedFrame)]
    audio = [f for f in down if isinstance(f, TTSAudioRawFrame)]
    assert tts.dropped_replies == 1
    assert all(f.metadata.get(TURN_SRC_KEY) == vad_start.id + 10 for f in started)
    assert any(f.metadata.get(TURN_SRC_KEY) == vad_start.id + 10 for f in audio)
    assert not any(f.metadata.get(TURN_SRC_KEY) == vad_start.id - 1 for f in audio)


def test_piper_init_and_reset_hardening(monkeypatch):
    from piper_tts import VOICE

    monkeypatch.setenv("VS_PIPER_VOICE", "   ")
    tts = PiperTTS()
    assert tts.voice_path == VOICE

    tts.reset(cut_below_id=float("nan"))  # type: ignore[arg-type]
    assert tts.cut_below_id == 0
    tts.reset(cut_below_id=-5)
    assert tts.cut_below_id == 0
    tts.reset(cut_below_id=42)
    assert tts.cut_below_id == 42


def test_piper_skips_empty_or_whitespace_text_without_starting_tts():
    from pipecat.frames.frames import TTSStartedFrame, TTSStoppedFrame

    tts = PiperTTS(pace=False)
    down, _ = asyncio.run(
        run_test(
            Pipeline([tts]),
            frames_to_send=[TextFrame(text=""), TextFrame(text="[whisper-llm]   ")],
        )
    )
    assert tts.speaking is False
    assert [f for f in down if isinstance(f, (TTSStartedFrame, TTSAudioRawFrame, TTSStoppedFrame))] == []


def test_piper_speak_handles_bad_chunks_odd_pcm_and_synthesis_error():
    from types import SimpleNamespace
    from unittest.mock import patch
    from pipecat.frames.frames import TTSStartedFrame, TTSStoppedFrame

    class _FakeVoice:
        def synthesize(self, text: str):
            yield SimpleNamespace(audio_int16_bytes=b"\x01\x02\x03\x04", sample_rate=0)
            yield SimpleNamespace(audio_int16_bytes=b"\x01", sample_rate=22050)
            yield SimpleNamespace(audio_int16_bytes=b"\x01\x02\x03\x04\xff", sample_rate=22050)
            yield SimpleNamespace(audio_int16_bytes=b"\x05\x06\x07\x08", sample_rate=20)

    async def _run_bad_chunks():
        tts = PiperTTS(pace=False)
        pushed = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        tts.push_frame = _capture  # type: ignore[method-assign]
        with patch("piper_tts.load_voice", return_value=_FakeVoice()):
            await tts.process_frame(TextFrame(text="hello"), FrameDirection.DOWNSTREAM)
        return tts, pushed

    tts, pushed = asyncio.run(_run_bad_chunks())
    audio = [f for f in pushed if isinstance(f, TTSAudioRawFrame)]
    assert tts.speaking is False
    assert len(audio) >= 2
    assert all(len(f.audio) % 2 == 0 and len(f.audio) > 0 for f in audio)
    assert any(isinstance(f, TTSStartedFrame) for f in pushed)
    assert any(isinstance(f, TTSStoppedFrame) for f in pushed)

    async def _run_error():
        tts_err = PiperTTS(pace=False)

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pass

        tts_err.push_frame = _capture  # type: ignore[method-assign]
        with patch("piper_tts.load_voice", side_effect=RuntimeError("synth boom")):
            with pytest.raises(RuntimeError, match="synth boom"):
                await tts_err.process_frame(TextFrame(text="boom"), FrameDirection.DOWNSTREAM)
        assert tts_err.speaking is False

    asyncio.run(_run_error())


def test_piper_bool_and_fractional_rate_and_malformed_metadata_guards(monkeypatch):
    import piper_tts

    monkeypatch.delenv("VS_PIPER_VOICE", raising=False)
    # Blank/whitespace voice_path falls back to default VOICE
    tts_blank = PiperTTS(voice_path="   ")
    assert tts_blank.voice_path == piper_tts.VOICE

    # reset() must ignore bool cut_below_id (isinstance(True, int) is True in Python)
    tts_blank.reset(cut_below_id=True)
    assert tts_blank.cut_below_id == 0

    # _speak() must skip bool rate and fractional 0 < rate < 1 (which would int() to 0 and ZeroDivisionError)
    class _Chunk:
        def __init__(self, data, rate):
            self.audio_int16_bytes = data
            self.sample_rate = rate

    class _FakeVoice:
        def synthesize(self, text):
            yield _Chunk(b"\x01\x02\x03\x04", True)
            yield _Chunk(b"\x01\x02\x03\x04", 0.5)
            yield _Chunk(b"\x01\x02\x03\x04", 16000)

    monkeypatch.setattr(piper_tts, "load_voice", lambda _p: _FakeVoice())

    async def _run():
        tts = PiperTTS(pace=True)
        out = []
        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            out.append(frame)
        tts.push_frame = _capture
        tts.reset(cut_below_id=10)

        # Malformed non-int TURN_SRC_KEY metadata must not raise TypeError on < comparison
        f_bad_meta = TextFrame(text="hello")
        f_bad_meta.metadata[piper_tts.TURN_SRC_KEY] = "not-an-int"
        await tts.process_frame(f_bad_meta, FrameDirection.DOWNSTREAM)
        audio_frames = [f for f in out if isinstance(f, TTSAudioRawFrame)]
        assert len(audio_frames) == 1
        assert audio_frames[0].sample_rate == 16000

        # Non-string frame.text must not raise AttributeError
        out.clear()
        f_none = TextFrame(text="x")
        f_none.text = None  # type: ignore[assignment]
        await tts.process_frame(f_none, FrameDirection.DOWNSTREAM)
        assert not any(isinstance(f, TTSAudioRawFrame) for f in out)

    asyncio.run(_run())


def test_cycle556_piper_tts_overflow_rate_bounds_memoryview_and_non_dict_meta(monkeypatch):
    import array
    import piper_tts
    from pipecat.frames.frames import InterruptionFrame, VADUserStartedSpeakingFrame

    huge = 10**400
    assert piper_tts._valid_cut_id(huge) is None
    assert piper_tts._valid_cut_id(True) is None
    assert piper_tts._valid_sample_rate(huge) is None
    assert piper_tts._valid_sample_rate(0) is None
    assert piper_tts._valid_sample_rate(-16000) is None
    assert piper_tts._valid_sample_rate(2_000_000) is None
    assert piper_tts._valid_sample_rate(22050) == 22050

    samples = array.array("h", [100, -100, 200, -200])
    mv = memoryview(samples)
    assert piper_tts._pcm16_bytes(mv) == samples.tobytes()
    assert piper_tts._pcm16_bytes("not-bytes") == b""

    class _Chunk:
        def __init__(self, data, rate):
            self.audio_int16_bytes = data
            self.sample_rate = rate

    class _FakeVoice:
        def synthesize(self, text):
            yield _Chunk(b"\x01\x02\x03\x04", huge)
            yield _Chunk(b"\x01\x02\x03\x04", -16000)
            yield _Chunk(b"\x01\x02\x03\x04", 5_000_000)
            yield _Chunk(mv, 16000)

    monkeypatch.setattr(piper_tts, "load_voice", lambda _p: _FakeVoice())

    async def _run():
        tts = PiperTTS(pace=False)
        out = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            out.append(frame)

        tts.push_frame = _capture

        # Non-int / bool frame.id on InterruptionFrame and VADUserStartedSpeakingFrame must not crash
        f_int = InterruptionFrame()
        f_int.id = True  # type: ignore[assignment]
        await tts.process_frame(f_int, FrameDirection.DOWNSTREAM)
        assert tts.cut_below_id == 0

        f_vad = VADUserStartedSpeakingFrame()
        f_vad.id = None  # type: ignore[assignment]
        await tts.process_frame(f_vad, FrameDirection.DOWNSTREAM)
        assert tts.cut_below_id == 0

        # Non-dict truthy metadata on TextFrame must not raise AttributeError
        f_txt = TextFrame(text="hello")
        f_txt.metadata = ["bad-meta"]  # type: ignore[assignment]
        await tts.process_frame(f_txt, FrameDirection.DOWNSTREAM)

        audio_frames = [f for f in out if isinstance(f, TTSAudioRawFrame)]
        assert len(audio_frames) == 1
        assert audio_frames[0].sample_rate == 16000
        assert audio_frames[0].audio == samples.tobytes()

        tts.reset(cut_below_id=huge)
        assert tts.cut_below_id == 0

    asyncio.run(_run())

def test_cycle568_piper_tts_released_memoryview_returns_empty():
    import piper_tts

    rel_mv = memoryview(bytearray(b"\x01\x02\x03\x04"))
    rel_mv.release()
    assert piper_tts._pcm16_bytes(rel_mv) == b""
def test_cycle583_bargein_during_text_push_aborts_speak_and_cancel_frame_resets():
    from pipecat.frames.frames import CancelFrame, TTSStartedFrame

    async def run():
        tts = PiperTTS(pace=False)
        pushed = []

        async def fake_push(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)
            if isinstance(frame, TextFrame):
                # Simulate an InterruptionFrame/reset racing during await push_frame(TextFrame)
                tts.reset()

        tts.push_frame = fake_push
        await tts.process_frame(TextFrame(text="Should not synthesize after race."), FrameDirection.DOWNSTREAM)
        assert not any(isinstance(f, (TTSStartedFrame, TTSAudioRawFrame)) for f in pushed)
        assert tts.speaking is False

        # Verify CancelFrame aborts active state and increments generation
        tts.speaking = True
        gen_before = tts._gen
        await tts.process_frame(CancelFrame(), FrameDirection.DOWNSTREAM)
        assert tts.speaking is False
        assert tts._gen == gen_before + 1
        assert any(isinstance(f, CancelFrame) for f in pushed)

    asyncio.run(run())


def test_cycle611_cancel_frame_advances_watermark_and_drops_untagged_stale_text():
    from pipecat.frames.frames import CancelFrame, TTSStartedFrame

    async def run():
        tts = PiperTTS(pace=False)
        pushed = []

        async def fake_push(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        tts.push_frame = fake_push
        cf = CancelFrame()
        cf.id = 100
        await tts.process_frame(cf, FrameDirection.DOWNSTREAM)
        assert tts.cut_below_id == 100

        # Stale untagged TextFrame (id < cut_below_id) must be dropped without speaking
        stale_untagged = TextFrame(text="stale untagged")
        stale_untagged.id = 90
        await tts.process_frame(stale_untagged, FrameDirection.DOWNSTREAM)
        assert tts.dropped_replies == 1
        assert tts.speaking is False
        assert not any(isinstance(f, (TextFrame, TTSStartedFrame)) for f in pushed)

        # Stale tagged TextFrame (src < cut_below_id) also dropped
        stale_tagged = TextFrame(text="stale tagged")
        stale_tagged.id = 120
        stale_tagged.metadata["vs_turn_src_id"] = 95
        await tts.process_frame(stale_tagged, FrameDirection.DOWNSTREAM)
        assert tts.dropped_replies == 2
        assert not any(isinstance(f, (TextFrame, TTSStartedFrame)) for f in pushed)

    asyncio.run(run())


def test_cycle614_piper_tts_end_frame_resets_and_drops_untagged_id_none_text():
    """EndFrame must synchronously reset PiperTTS and advance cut_below_id; untagged
    TextFrames with id=None arriving after a watermark must be dropped."""
    from pipecat.frames.frames import EndFrame, TTSStartedFrame

    async def run():
        tts = PiperTTS(pace=False)
        pushed = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        tts.push_frame = _capture  # type: ignore[method-assign]
        tts.speaking = True
        gen_before = tts._gen
        end = EndFrame()
        await tts.process_frame(end, FrameDirection.DOWNSTREAM)
        assert tts.speaking is False
        assert tts._gen == gen_before + 1
        assert tts.cut_below_id >= end.id
        assert any(isinstance(f, EndFrame) for f in pushed)

        # Untagged TextFrame with id=None must be dropped when cut_below_id > 0.
        untagged = TextFrame(text="stale untagged")
        untagged.id = None  # type: ignore[assignment]
        await tts.process_frame(untagged, FrameDirection.DOWNSTREAM)
        assert tts.dropped_replies == 1
        assert not any(isinstance(f, (TTSStartedFrame, TTSAudioRawFrame)) for f in pushed)

    asyncio.run(run())


def test_cycle640_piper_tts_rejects_negative_cut_id():
    """Cycle 640: PiperTTS _valid_cut_id rejects negative ints/floats and ignores negative reset watermarks."""
    import piper_tts

    assert piper_tts._valid_cut_id(-1) is None
    assert piper_tts._valid_cut_id(-2.7) is None
    assert piper_tts._valid_cut_id(0) == 0
    assert piper_tts._valid_cut_id(15) == 15

    tts = PiperTTS()
    tts.reset(cut_below_id=-10)
    assert tts.cut_below_id == 0


def test_cycle679_piper_tts_closes_generator_on_bargein_and_emits_stopped_on_error(monkeypatch):
    """Cycle 679: PiperTTS closes synthesis generator on barge-in, serializes via per-voice lock, and emits TTSStoppedFrame + counts errors on synthesis failure."""
    import piper_tts
    from types import SimpleNamespace
    from pipecat.frames.frames import TTSStartedFrame, TTSStoppedFrame

    closed_flags: list[bool] = []

    class _BargeInVoice:
        def synthesize(self, text):
            try:
                yield SimpleNamespace(audio_int16_bytes=b"\x01\x00" * 640, sample_rate=16000)
                yield SimpleNamespace(audio_int16_bytes=b"\x02\x00" * 640, sample_rate=16000)
            finally:
                closed_flags.append(True)

    class _FailingVoice:
        def synthesize(self, text):
            try:
                yield SimpleNamespace(audio_int16_bytes=b"\x01\x00" * 320, sample_rate=16000)
                raise RuntimeError("synthetic piper error")
            finally:
                closed_flags.append(True)

    async def run():
        # Part 1: barge-in mid-sentence closes generator
        monkeypatch.setattr(piper_tts, "load_voice", lambda _p=None: _BargeInVoice())
        tts = PiperTTS(pace=False)
        pushed = []

        async def _capture_barge(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)
            if isinstance(frame, TTSAudioRawFrame):
                # Trigger barge-in after first audio chunk
                tts._gen += 1
                tts.speaking = False

        tts.push_frame = _capture_barge  # type: ignore[method-assign]
        await tts.process_frame(TextFrame(text=piper_tts.PREFIX + "hello world"), FrameDirection.DOWNSTREAM)
        assert closed_flags == [True], "generator must be closed on barge-in"

        # Part 2: synthesis exception emits TTSStoppedFrame, closes generator, increments errors, and propagates
        closed_flags.clear()
        pushed.clear()
        monkeypatch.setattr(piper_tts, "load_voice", lambda _p=None: _FailingVoice())
        tts2 = PiperTTS(pace=False)

        async def _capture_err(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        tts2.push_frame = _capture_err  # type: ignore[method-assign]
        with pytest.raises(RuntimeError, match="synthetic piper error"):
            await tts2.process_frame(TextFrame(text=piper_tts.PREFIX + "fail please"), FrameDirection.DOWNSTREAM)
        assert tts2.errors == 1
        assert tts2.speaking is False
        assert closed_flags == [True], "generator must be closed on synthesis error"
        assert any(isinstance(f, TTSStartedFrame) for f in pushed)
        assert any(isinstance(f, TTSStoppedFrame) for f in pushed)

    asyncio.run(run())


def test_cycle715_piper_tts_bounds_text_and_chunks_guards_upstream_and_preserves_error_on_stopped_fail(monkeypatch):
    """Cycle 715: PiperTTS ignores UPSTREAM TextFrame, clamps oversized text/PCM chunks, and preserves synthesis error if TTSStoppedFrame push fails."""
    import piper_tts
    from types import SimpleNamespace
    from pipecat.frames.frames import TTSStartedFrame, TTSStoppedFrame

    seen_texts: list[str] = []

    class _CapturingVoice:
        def synthesize(self, text):
            seen_texts.append(text)
            # Emit a chunk larger than a temporarily lowered _MAX_CHUNK_BYTES
            yield SimpleNamespace(audio_int16_bytes=b"\x01\x00" * 2000, sample_rate=16000)

    class _FailingVoice:
        def synthesize(self, text):
            yield SimpleNamespace(audio_int16_bytes=b"\x01\x00" * 160, sample_rate=16000)
            raise RuntimeError("primary synth error")

    async def _run():
        # 1. Upstream TextFrame passes through without synthesis
        monkeypatch.setattr(piper_tts, "load_voice", lambda _p=None: _CapturingVoice())
        monkeypatch.setattr(piper_tts, "_MAX_CHUNK_BYTES", 640)
        tts = PiperTTS(pace=False)
        pushed = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append((frame, direction))

        tts.push_frame = _capture  # type: ignore[method-assign]
        up = TextFrame(text=piper_tts.PREFIX + "do not speak upstream")
        await tts.process_frame(up, FrameDirection.UPSTREAM)
        assert seen_texts == []
        assert pushed == [(up, FrameDirection.UPSTREAM)]

        # 2. Oversized text clamped to _MAX_TEXT_CHARS and oversized PCM chunk clamped to _MAX_CHUNK_BYTES
        pushed.clear()
        huge = TextFrame(text=piper_tts.PREFIX + ("z" * (piper_tts._MAX_TEXT_CHARS + 500)))
        await tts.process_frame(huge, FrameDirection.DOWNSTREAM)
        assert len(seen_texts) == 1 and len(seen_texts[0]) == piper_tts._MAX_TEXT_CHARS
        audio_bytes = sum(len(f.audio) for f, _ in pushed if isinstance(f, TTSAudioRawFrame))
        assert audio_bytes == 640

        # 3. If pushing TTSStoppedFrame raises during error cleanup, original synthesis error still propagates
        monkeypatch.setattr(piper_tts, "load_voice", lambda _p=None: _FailingVoice())
        tts2 = PiperTTS(pace=False)

        async def _fail_on_stopped(frame, direction=FrameDirection.DOWNSTREAM):
            if isinstance(frame, TTSStoppedFrame):
                raise ConnectionError("downstream closed")

        tts2.push_frame = _fail_on_stopped  # type: ignore[method-assign]
        with pytest.raises(RuntimeError, match="primary synth error"):
            await tts2.process_frame(TextFrame(text=piper_tts.PREFIX + "boom"), FrameDirection.DOWNSTREAM)
        assert tts2.errors == 1
        assert tts2.speaking is False
        await tts.cleanup()
        await tts2.cleanup()

    asyncio.run(_run())


def test_cycle727_piper_tts_mapping_metadata_and_bounded_cut_id(monkeypatch):
    """Cycle 727: PiperTTS accepts MappingProxyType metadata and bounds _valid_cut_id to sys.maxsize."""
    import sys
    from types import MappingProxyType
    import piper_tts
    from pipecat.frames.frames import InterruptionFrame, TextFrame, TTSAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    assert piper_tts._valid_cut_id(sys.maxsize) == sys.maxsize
    assert piper_tts._valid_cut_id(sys.maxsize + 1) is None
    assert piper_tts._valid_cut_id(float(sys.maxsize) * 2.0) is None

    class _Chunk:
        audio_int16_bytes = b"\x01\x02" * 320
        sample_rate = 16000

    class _FakeVoice:
        def synthesize(self, text):
            yield _Chunk()

    monkeypatch.setattr(piper_tts, "load_voice", lambda _p: _FakeVoice())

    async def _run():
        tts = piper_tts.PiperTTS()
        out = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            out.append(frame)

        tts.push_frame = _capture

        # Oversized InterruptionFrame.id must not poison cut_below_id
        bad_intr = InterruptionFrame()
        bad_intr.id = sys.maxsize + 99
        await tts.process_frame(bad_intr, FrameDirection.DOWNSTREAM)
        assert tts.cut_below_id == 0

        # Set cut_below_id to 10
        intr = InterruptionFrame()
        intr.id = 10
        await tts.process_frame(intr, FrameDirection.DOWNSTREAM)
        assert tts.cut_below_id == 10

        # Stale TextFrame with MappingProxyType metadata (src=5 < 10) must be dropped
        stale = TextFrame(text="stale turn")
        stale.id = 50
        stale.metadata = MappingProxyType({piper_tts.TURN_SRC_KEY: 5})
        await tts.process_frame(stale, FrameDirection.DOWNSTREAM)
        assert not any(isinstance(f, TTSAudioRawFrame) for f in out)

        # Fresh TextFrame with MappingProxyType metadata (src=12 >= 10) must speak and tag output
        fresh = TextFrame(text="fresh turn")
        fresh.id = 60
        fresh.metadata = MappingProxyType({piper_tts.TURN_SRC_KEY: 12})
        await tts.process_frame(fresh, FrameDirection.DOWNSTREAM)
        audio = [f for f in out if isinstance(f, TTSAudioRawFrame)]
        assert len(audio) == 1
        assert audio[0].metadata.get(piper_tts.TURN_SRC_KEY) == 12

    asyncio.run(_run())


def test_cycle741_piper_tts_path_control_char_and_bounds_guards(monkeypatch):
    """Cycle 741: _resolve_voice_path rejects bytes/control-chars/overlong paths; voice_available returns False."""
    import piper_tts

    for bad in (
        b"/tmp/voice.onnx",
        bytearray(b"/tmp/voice.onnx"),
        "/tmp/voice\x00.onnx",
        "/tmp/voice\n.onnx",
        Path("/tmp/voice\x07.onnx"),
        "/tmp/" + "v" * 4100 + ".onnx",
    ):
        with pytest.raises(ValueError):
            piper_tts._resolve_voice_path(bad)
        assert piper_tts.voice_available(bad) is False

    monkeypatch.setenv("VS_PIPER_VOICE", "/tmp/env\n.onnx")
    with pytest.raises(ValueError):
        piper_tts._resolve_voice_path()
    assert piper_tts.voice_available() is False
