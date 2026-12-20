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
