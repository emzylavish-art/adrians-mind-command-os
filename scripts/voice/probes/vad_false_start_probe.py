"""Silero VAD false-start probe: feeds SYNTHETIC non-user audio (seeded white/pink noise at fixed RMS,
and the bot's own Piper voice attenuated to model leftover speaker echo) through pipecat's
SileroVADAnalyzer in 20 ms buffers and counts QUIET->SPEAKING onsets per start_secs. Every onset on
these inputs would be a false barge-in. A real speech clip (JFK) is the positive control.
Usage: python vad_false_start_probe.py > probe-results/vad_false_start.json"""
import asyncio, json
import numpy as np
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.audio.vad.vad_analyzer import VADParams, VADState

SR = 16000

def load24(path):
    x = np.frombuffer(open(path, "rb").read(), dtype=np.int16).astype(np.float32)
    return np.interp(np.arange(0, len(x), 1.5), np.arange(len(x)), x)

def scale(x, rms):
    return np.clip(x * (rms / max(np.sqrt((x ** 2).mean()), 1e-6)), -32768, 32767).astype(np.int16)

def pink(n, rng):
    w = np.fft.rfft(rng.standard_normal(n)); f = np.arange(len(w)); f[0] = 1
    return np.fft.irfft(w / np.sqrt(f), n)

async def onsets(pcm: np.ndarray, start_secs: float):
    vad = SileroVADAnalyzer(sample_rate=SR, params=VADParams(start_secs=start_secs, stop_secs=0.2))
    vad.set_sample_rate(SR)
    b, f, prev, on = pcm.tobytes(), 640, VADState.QUIET, []
    for i in range(0, len(b) - f + 1, f):
        st = await vad.analyze_audio(b[i:i + f])
        if st == VADState.SPEAKING and prev != VADState.SPEAKING and prev != VADState.STOPPING:
            on.append(round((i + f) / 32.0))
        prev = st
    return on

async def main():
    rng = np.random.default_rng(1234); n = SR * 10
    bot = load24("fixtures/audio/synth_pause_clip_24k.pcm"); bot_rms = np.sqrt((bot ** 2).mean())
    cases = {}
    for r in (100, 300, 1000, 3000):
        cases[f"white_noise_rms{r}_10s"] = scale(rng.standard_normal(n), r)
        cases[f"pink_noise_rms{r}_10s"] = scale(pink(n, rng), r)
    for db in (-30, -20, -12, -6):
        g = 10 ** (db / 20)
        cases[f"bot_piper_echo_{db}dB"] = np.clip(bot * g, -32768, 32767).astype(np.int16)
        cases[f"bot_piper_echo_{db}dB_plus_pink300"] = np.clip(
            bot * g + scale(pink(len(bot), rng), 300), -32768, 32767).astype(np.int16)
    cases["CONTROL_jfk_real_speech"] = np.concatenate([load24("fixtures/audio/probe_clip_24k.pcm"), np.zeros(SR)]).astype(np.int16)
    out = {"label": "MEASURED LOCAL Silero VAD decisions (pipecat SileroVADAnalyzer, stop_secs 0.2, 20 ms buffers) on SYNTHETIC inputs: seeded noise and attenuated Piper bot voice as a model of leftover echo. Not a real room or real echo-canceller output.",
           "bot_voice_rms_0dB": round(float(bot_rms), 1), "onsets_ms_by_case": {}}
    for name, pcm in cases.items():
        out["onsets_ms_by_case"][name] = {str(s): await onsets(pcm, s) for s in (0.2, 0.1, 0.05)}
    print(json.dumps(out, indent=1))

asyncio.run(main())
