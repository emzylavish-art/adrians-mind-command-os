#!/usr/bin/env python3
"""whisper_loop fully local speech-in -> speech-out probe (no key, no network).

Running pipeline: FasterWhisperSTT (tiny.en, int8, CPU) -> StubLLM (echo, 0 ms) -> PiperTTS
(en_US-lessac-low, CPU) -> SpeakStateBridge. Input: fixtures/audio/probe_clip_24k.pcm as 20 ms
InputAudioRawFrames (unpaced), then VADUserStoppedSpeakingFrame. Measures:
- end_of_speech_to_first_audio: VAD stop frame -> first TTSAudioRawFrame out of PiperTTS
  (STT + stub LLM + Piper first sentence). LLM is a stub, so a real LLM adds its own time.
- bargein_to_tts_stop: Speak State bargein through SpeakStateBusFeeder while Piper is
  pushing audio -> PiperTTS.speaking False, plus audio chunks pushed after the bargein.
  PiperTTS runs with pace=True (20 ms sleep per 20 ms chunk, standing in for a playback-rate
  output) so there is still audio playing when the bargein lands.
Models preloaded, 1 warm-up run. Run with server/pipecat/.venv/bin/python.
"""

from __future__ import annotations

import asyncio
import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
from _common import fail, ok, skip  # noqa: E402

PROBE = "whisper_loop_local_v2v"
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
for d in ("server/speak_state", "server/whisper_loop"):
    sys.path.insert(0, os.path.join(ROOT, d))
RUNS = int(os.environ.get("VS_V2V_RUNS", "5"))


def _stats(v):
    v = sorted(v)
    return {"n": len(v), "p50_ms": round(v[len(v) // 2], 1), "max_ms": round(v[-1], 1)} if v else {"n": 0}


def main() -> int:
    try:
        from pipecat.frames.frames import InputAudioRawFrame, VADUserStoppedSpeakingFrame
        from pipecat.pipeline.pipeline import Pipeline
        from pipecat.tests.utils import SleepFrame, run_test

        from bus_feeder import SpeakStateBusFeeder
        from loop import StubLLM
        from piper_tts import PiperTTS, load_voice, voice_available
        from speak_state_bridge import SpeakStateBridge
        from whisper_stt import FasterWhisperSTT, load_model
    except Exception as e:
        return skip(PROBE, f"pipecat, faster-whisper or piper-tts not importable ({e!r})")
    if not voice_available():
        return skip(PROBE, "Piper voice .models/piper/en_US-lessac-low.onnx missing")
    pcm = open(os.path.join(ROOT, "fixtures", "audio", "probe_clip_24k.pcm"), "rb").read()
    step = 24000 * 2 * 20 // 1000

    async def one():
        stt, tts = FasterWhisperSTT(), PiperTTS(pace=True)
        bridge = SpeakStateBridge(emit=lambda e: None, mode="whisper_loop")
        feeder = SpeakStateBusFeeder(bridge)
        mark: dict = {}
        frames = [InputAudioRawFrame(audio=pcm[j:j + step], sample_rate=24000, num_channels=1)
                  for j in range(0, len(pcm), step)]

        async def scenario():
            for _ in range(4000):
                if tts.first_audio_t:
                    break
                await asyncio.sleep(0.001)
            if tts.first_audio_t:
                await asyncio.sleep(0.15)  # let it speak a little
                if tts.speaking:
                    before = tts.chunks_pushed
                    t0 = time.perf_counter()
                    feeder.publish({"type": "bargein", "source": "probe"})
                    for _ in range(4000):
                        if not tts.speaking:
                            mark["bargein_ms"] = (time.perf_counter() - t0) * 1000.0
                            break
                        await asyncio.sleep(0.0005)
                    await asyncio.sleep(0.05)
                    mark["chunks_after"] = tts.chunks_pushed - before
            feeder.close()

        stop = VADUserStoppedSpeakingFrame()
        await asyncio.gather(
            run_test(Pipeline([stt, StubLLM(), tts, bridge]), frames_to_send=frames + [stop, SleepFrame(sleep=2.5)]),
            feeder.run(),
            scenario(),
        )
        res = {"stt_ms": stt.last_latency_ms, "transcript": (stt.transcripts or [""])[-1],
               "tts_first_audio_ms": (tts.first_audio_ms or [None])[0]}
        if stt.last_latency_ms is not None and tts.first_audio_ms:
            res["v2v_ms"] = stt.last_latency_ms + tts.first_audio_ms[0]
        res.update(mark)
        return res

    try:
        load_model()
        load_voice()
        out = [asyncio.run(one()) for _ in range(RUNS + 1)][1:]
    except Exception as e:
        return fail(PROBE, f"{type(e).__name__}: {e}")
    v2v = [r["v2v_ms"] for r in out if "v2v_ms" in r]
    if not v2v:
        return fail(PROBE, "no audio produced")
    return ok(PROBE, {
        "end_of_speech_to_first_audio_ms_p50": _stats(v2v)["p50_ms"],
        "end_of_speech_to_first_audio_ms_max": _stats(v2v)["max_ms"],
    }, {
        "kind": "MEASURED LOCAL (real faster-whisper STT + real Piper TTS on box CPU, stub LLM, recorded clip, no network)",
        "runs": len(out), "warmup_runs": 1,
        "stt_ms": _stats([r["stt_ms"] for r in out if r.get("stt_ms")]),
        "tts_first_audio_ms": _stats([r["tts_first_audio_ms"] for r in out if r.get("tts_first_audio_ms")]),
        "bargein_to_tts_stop_ms": _stats([r["bargein_ms"] for r in out if "bargein_ms" in r]),
        "audio_chunks_after_bargein": [r.get("chunks_after") for r in out],
        "transcript": out[-1]["transcript"],
        "note": "v2v here = STT latency + Piper first-audio latency, measured by each processor; the LLM is an echo stub (0 ms) and input frames are unpaced; TTS output paced at playback rate. Not a live mic or speaker measurement. Box shared with other agents.",
    })


if __name__ == "__main__":
    raise SystemExit(main())
