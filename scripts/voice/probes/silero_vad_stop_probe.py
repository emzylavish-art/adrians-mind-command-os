"""Real Silero VAD stop-delay probe: feeds a recorded 24 kHz clip (resampled to 16 kHz) plus
trailing silence through pipecat's SileroVADAnalyzer in 20 ms buffers and reports, for each
stop_secs, when SPEAKING->QUIET fires relative to the last frame >= 400 RMS (the threshold the
whisper_loop pause tracker uses). Also lists mid-utterance STOPPING spans that did not end the
turn. Usage: python silero_vad_stop_probe.py [clip.pcm] [trail_ms]"""
import asyncio, json, sys
import numpy as np
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.audio.vad.vad_analyzer import VADParams, VADState


async def run(pcm16k: bytes, stop_secs: float):
    vad = SileroVADAnalyzer(sample_rate=16000, params=VADParams(stop_secs=stop_secs))
    vad.set_sample_rate(16000)
    f = 320 * 2
    prev, stops, quiet_at = None, [], []
    for i in range(0, len(pcm16k) - f + 1, f):
        st = await vad.analyze_audio(pcm16k[i:i + f])
        t = (i + f) / 32.0  # ms at end of this buffer
        if st != prev:
            if st == VADState.STOPPING: stops.append(t)
            if st == VADState.QUIET and prev in (VADState.STOPPING, VADState.SPEAKING): quiet_at.append(t)
            prev = st
    return stops, quiet_at


async def main(path, trail_ms):
    x = np.frombuffer(open(path, "rb").read(), dtype=np.int16).astype(np.float32)
    y = np.interp(np.arange(0, len(x), 1.5), np.arange(len(x)), x).astype(np.int16)  # 24k -> 16k
    y = np.concatenate([y, np.zeros(int(16 * trail_ms), dtype=np.int16)])
    fr = [np.sqrt((y[i:i + 320].astype(np.float32) ** 2).mean()) for i in range(0, len(y) - 319, 320)]
    last_loud = (max(i for i, v in enumerate(fr) if v >= 400) + 1) * 20.0
    out = {"label": "MEASURED LOCAL (real Silero VAD via pipecat 1.15.0 SileroVADAnalyzer, recorded clip, 20 ms buffers)",
           "clip": path, "trail_ms": trail_ms, "last_frame_over_400rms_ms": last_loud, "by_stop_secs": {}}
    for s in (0.2, 0.3, 0.5, 0.8):
        stops, quiet = await run(y.tobytes(), s)
        final = quiet[-1] if quiet else None
        out["by_stop_secs"][str(s)] = {"stopping_at_ms": stops, "quiet_at_ms": quiet,
                                       "turn_end_after_last_loud_ms": round(final - last_loud, 1) if final else None}
    print(json.dumps(out, indent=1))

if __name__ == "__main__":
    a = sys.argv[1:]
    asyncio.run(main(a[0] if a else "fixtures/audio/probe_clip_24k.pcm", float(a[1]) if len(a) > 1 else 1500))
