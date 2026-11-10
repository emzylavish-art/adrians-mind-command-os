"""Multi-pause speculative-tail probe: feeds a recorded clip through FasterWhisperSTT's pause
tracker in real time (20 ms frames, real faster-whisper model) and counts spec launches,
misses (speech resumed), gated skips (stale thread still busy) and stale-thread busy time.
Usage: python whisper_spec_multipause_probe.py [clip.pcm] [rate]"""
import asyncio, json, os, sys, time
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "../../../server/whisper_loop"))
os.environ.setdefault("VS_WHISPER_SPEC_MS", "120")
from whisper_stt import FasterWhisperSTT, load_model  # noqa: E402


async def main(path, rate):
    pcm = open(path, "rb").read()
    stt = FasterWhisperSTT(prefix=True)
    stt._rate = rate
    load_model(stt.model_name)
    launches, busy = [], []
    orig = stt._transcribe

    def timed(a):
        t = time.perf_counter(); r = orig(a); busy.append((time.perf_counter() - t) * 1000.0); return r
    stt._transcribe = timed
    if os.environ.get("PROBE_NO_GATE") == "1":  # baseline: old behaviour, stale jobs untracked
        stt._retire = lambda job: job.add_done_callback(lambda t: t.cancelled() or t.exception())
    f = rate * 20 // 1000 * 2
    t0 = time.perf_counter()
    for i in range(0, len(pcm) - f + 1, f):
        before = stt._spec
        stt._buf.extend(pcm[i:i + f]); stt._track_pause(pcm[i:i + f])
        if stt._spec is not None and stt._spec is not before:
            launches.append(round(i / (2 * rate) * 1000.0))
        await asyncio.sleep(max(0.0, t0 + (i + f) / (2 * rate) - time.perf_counter()))
    await asyncio.gather(*stt._jobs, *stt._stale, *( [stt._spec[2]] if stt._spec else []))
    return {"label": "MEASURED LOCAL (recorded clip, real-time paced 20 ms frames, real faster-whisper "
                     + stt.model_name + ", shared box)", "gate": os.environ.get("PROBE_NO_GATE") != "1", "spec_ms": stt.spec_ms, "pause_ms": stt.pause_ms,
            "clip_ms": round(len(pcm) / (2 * rate) * 1000.0), "spec_launches": len(launches),
            "spec_launch_at_ms": launches, "spec_misses": stt.spec_misses,
            "spec_skipped_gated": stt.spec_skipped, "prefix_commits": stt.prefix_commits,
            "stt_call_ms": [round(b, 1) for b in busy]}

if __name__ == "__main__":
    a = sys.argv[1:]
    print(json.dumps(asyncio.run(main(a[0] if a else "fixtures/audio/probe_clip_24k.pcm",
                                      int(a[1]) if len(a) > 1 else 24000)), indent=1))
