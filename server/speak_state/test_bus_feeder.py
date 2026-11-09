"""Out-of-pipeline bus feeder drives barge-in in a running pipecat pipeline (in-process)."""

from __future__ import annotations

import asyncio
import sys
import time
from pathlib import Path

_HERE = Path(__file__).resolve().parent
for p in (_HERE, _HERE.parent / "pipecat"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from pipecat.frames.frames import TranscriptionFrame  # noqa: E402
from pipecat.pipeline.pipeline import Pipeline  # noqa: E402
from pipecat.tests.utils import SleepFrame, run_test  # noqa: E402

from bus_feeder import SpeakStateBusFeeder  # noqa: E402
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
