"""Echo guard probe: real Silero VAD (pipecat, start_secs 0.1, stop_secs 0.2) finds speech onsets in a
SYNTHETIC mic signal; at each onset EchoGuard (server/whisper_loop/echo_guard.py) checks the 200 ms
of mic before it against the bot's own playback reference. An onset passes as barge-in only if the
residual ratio is over threshold. Echo is the Piper bot clip delayed and attenuated, optionally
through a synthetic exponential-decay room response; 'barge' cases add the real JFK clip on top.
Usage: python vad_echo_guard_probe.py > probe-results/vad_echo_guard.json"""
import asyncio, json, os, sys
import numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "../../../server/whisper_loop"))
from echo_guard import EchoGuard, NlmsEchoGuard, SR
MODE = os.environ.get('VS_GUARD', 'onetap')  # onetap | nlms
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.audio.vad.vad_analyzer import VADParams, VADState


def load24(p):
    x = np.frombuffer(open(p, "rb").read(), dtype=np.int16).astype(np.float32)
    return np.interp(np.arange(0, len(x), 1.5), np.arange(len(x)), x)


def pink(n, rng, rms):
    w = np.fft.rfft(rng.standard_normal(n)); f = np.arange(len(w)); f[0] = 1
    y = np.fft.irfft(w / np.sqrt(f), n); return y * rms / np.sqrt((y ** 2).mean())


async def onsets(pcm):
    vad = SileroVADAnalyzer(sample_rate=SR, params=VADParams(start_secs=0.1, stop_secs=0.2)); vad.set_sample_rate(SR)
    b, prev, on = pcm.astype(np.int16).tobytes(), VADState.QUIET, []
    for i in range(0, len(b) - 639, 640):
        st = await vad.analyze_audio(b[i:i + 640])
        if st == VADState.SPEAKING and prev not in (VADState.SPEAKING, VADState.STOPPING):
            on.append((i + 640) // 2)  # sample index at end of buffer
        prev = st
    return on


async def main():
    rng = np.random.default_rng(7)
    bot = load24("fixtures/audio/synth_pause_clip_24k.pcm"); n = len(bot)
    jfk = load24("fixtures/audio/probe_clip_24k.pcm")[:n]; jfk = np.pad(jfk, (0, n - len(jfk)))
    t = np.arange(int(0.25 * SR)); ir_rev = rng.standard_normal(len(t)) * np.exp(-t / (0.06 * SR)); ir_rev[0] = 4.0
    ir_rev /= np.sqrt((ir_rev ** 2).sum())

    def echo(db, delay_ms, room):
        x = np.convolve(bot, ir_rev)[:n] if room else bot
        d = int(SR * delay_ms / 1000); return np.concatenate([np.zeros(d), x[:n - d]]) * 10 ** (db / 20)
    cases = {}
    for db in (-20, -6):
        for dl in (40, 120):
            cases[f"echo_{db}dB_{dl}ms"] = echo(db, dl, False)
            cases[f"echo_{db}dB_{dl}ms_pink300"] = echo(db, dl, False) + pink(n, rng, 300)
            cases[f"echo_room_{db}dB_{dl}ms"] = echo(db, dl, True)
    cases["barge_jfk_plus_echo_-12dB_40ms"] = jfk + echo(-12, 40, False)
    cases["barge_jfk_plus_room_echo_-12dB_40ms"] = jfk + echo(-12, 40, True)
    out = {"label": "MEASURED LOCAL: real Silero VAD + EchoGuard decisions on SYNTHETIC mic mixes (Piper bot voice as echo, synthetic room response, real JFK clip as the barging user). Not a real room, mic, or echo canceller.",
           "guard": ({"type": MODE, "taps_ms": 400, "mu": 0.5, "window_ms": 200, "threshold": 0.5, "adapts_during_double_talk": True} if MODE in ("nlms", "nlms_dual") else {"type": "onetap", "window_ms": 200, "max_lag_ms": 300, "threshold": 0.5}), "cases": {}}
    w = int(0.2 * SR)
    for name, mic in cases.items():
        g = EchoGuard(ref_ms=len(bot) / SR * 1000 + 50, max_lag_ms=300, lag_step_ms=1.0)
        rows = []
        if MODE in ("nlms", "nlms_dual"):  # stream mic + playback in 20 ms blocks; ratio after each block
            ng = NlmsEchoGuard(taps_ms=400, mu=0.5, window_ms=200, dual=(MODE == "nlms_dual")); ratios = {}
            for i in range(0, n - 319, 320):
                ng.process(mic[i:i + 320], bot[i:i + 320]); ratios[i + 320] = ng.residual_ratio()
            for s in await onsets(np.clip(mic, -32768, 32767)):
                r = ratios.get(s, 1.0)
                rows.append({"onset_ms": round(s / 16), "residual_ratio": round(r, 3), "passes_as_user": r > 0.5})
            out["cases"][name] = {"onsets": len(rows), "passed_as_user": sum(x["passes_as_user"] for x in rows), "detail": rows}
            continue
        for s in await onsets(np.clip(mic, -32768, 32767)):
            g.ref[:] = 0; seg = bot[:s]; g.push_playback(np.clip(seg, -32768, 32767).astype(np.int16))
            r = g.residual_ratio(mic[max(0, s - w):s]) if s >= w else 1.0
            rows.append({"onset_ms": round(s / 16), "residual_ratio": round(r, 3), "passes_as_user": r > 0.5})
        out["cases"][name] = {"onsets": len(rows), "passed_as_user": sum(x["passes_as_user"] for x in rows), "detail": rows}
    print(json.dumps(out, indent=1))

asyncio.run(main())
