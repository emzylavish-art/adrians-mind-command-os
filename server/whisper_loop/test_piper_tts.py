"""Real Piper TTS in a running pipeline: speaks audio frames, stops on bargein (skips if absent)."""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import pytest

_HERE = Path(__file__).resolve().parent
for p in (_HERE, _HERE.parent / "speak_state"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

pytest.importorskip("piper")

from pipecat.frames.frames import TextFrame, TTSAudioRawFrame  # noqa: E402
from pipecat.pipeline.pipeline import Pipeline  # noqa: E402
from pipecat.tests.utils import SleepFrame, run_test  # noqa: E402

from bus_feeder import SpeakStateBusFeeder  # noqa: E402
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
