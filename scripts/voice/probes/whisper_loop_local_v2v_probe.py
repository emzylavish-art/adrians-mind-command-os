#!/usr/bin/env python3
"""whisper_loop fully local speech-in -> speech-out probe (no key, no network).

Running pipeline: FasterWhisperSTT (tiny.en, int8, CPU) -> LocalLLM (llama.cpp, Qwen2.5-0.5B-Instruct
q4_k_m, CPU; falls back to the echo StubLLM when the GGUF or llama-cpp-python is absent) -> PiperTTS
(en_US-lessac-low, CPU) -> SpeakStateBridge. Input: fixtures/audio/probe_clip_24k.pcm as 20 ms
InputAudioRawFrames (unpaced), then VADUserStoppedSpeakingFrame. Measures:
- end_of_speech_to_first_audio: VAD stop frame -> first TTSAudioRawFrame out of PiperTTS
  (STT + LLM first clause + Piper first audio of that clause).
- bargein_to_tts_stop: Speak State bargein through SpeakStateBusFeeder while Piper is
  pushing audio -> PiperTTS.speaking False, plus audio chunks pushed after the bargein.
  PiperTTS runs with pace=True (20 ms sleep per 20 ms chunk, standing in for a playback-rate
  output) so there is still audio playing when the bargein lands.
Models preloaded, 1 warm-up run. Run with server/pipecat/.venv/bin/python.
"""

from __future__ import annotations

import asyncio
import math
import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
from _common import fail, ok, skip  # noqa: E402

PROBE = "whisper_loop_local_v2v"
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
for d in ("server/speak_state", "server/whisper_loop"):
    sys.path.insert(0, os.path.join(ROOT, d))

def _safe_round(val):
    if isinstance(val, bool):
        return val
    if isinstance(val, float):
        return round(val, 1) if math.isfinite(val) else None
    return val


def _has_control_chars(s: str) -> bool:
    return any(ord(c) < 0x20 or ord(c) == 0x7F for c in s)


def _validate_path(raw: object, name: str = "path") -> str:
    if not isinstance(raw, (str, os.PathLike)):
        raise ValueError(f"{name} must be a path or str, got {type(raw).__name__}")
    raw_s = os.fspath(raw)
    if not isinstance(raw_s, str) or not raw_s.strip() or _has_control_chars(raw_s):
        raise ValueError(f"{name} must be a non-empty str path without ASCII control characters")
    return raw_s


def _parse_runs(raw: str | None, default: int = 5) -> int:
    if isinstance(default, bool) or not isinstance(default, int) or default < 1 or default > sys.maxsize:
        raise ValueError(f"default runs must be a positive integer <= {sys.maxsize}, got {default!r}")
    if raw is None:
        return default
    if isinstance(raw, bool):
        raise ValueError(f"runs must be a positive integer, got {raw!r}")
    if isinstance(raw, str):
        if _has_control_chars(raw):
            raise ValueError(f"runs must not contain ASCII control characters, got {raw!r}")
        raw = raw.strip()
        if not raw:
            raise ValueError("runs must be a positive integer, got empty string")
    elif not isinstance(raw, int):
        raise ValueError(f"runs must be a positive integer, got {raw!r}")
    val = int(raw)
    if val < 1 or val > sys.maxsize:
        raise ValueError(f"runs must be a positive integer <= {sys.maxsize}, got {raw!r}")
    return val


def _load_pcm16(path: str | os.PathLike[str]) -> bytes:
    p = _validate_path(path, "path")
    with open(p, "rb") as f:
        raw = f.read()
    if len(raw) % 2:
        raw = raw[:-1]
    if len(raw) < 2:
        raise ValueError(f"PCM clip is empty: {p}")
    return raw


# Reference transcripts for the bundled fixtures (see fixtures/audio/README.md); VS_V2V_REF overrides.
_REFS = {
    "probe_clip_24k.pcm": "And so my fellow Americans ask not",
    "synth_pause_clip_24k.pcm": "What is the weather like in Lagos and should I bring an umbrella today?",
}


def _norm_words(text: object) -> list[str]:
    if not isinstance(text, str):
        return []
    return "".join(c.lower() if c.isalnum() or c.isspace() else " " for c in text[:4096]).split()


def _wer(ref: object, hyp: object) -> float | None:
    """Word error rate (S+D+I)/N after lowercasing and stripping punctuation; None without a reference."""
    r, h = _norm_words(ref), _norm_words(hyp)
    if not r:
        return None
    prev = list(range(len(h) + 1))
    for i, rw in enumerate(r, 1):
        cur = [i] + [0] * len(h)
        for j, hw in enumerate(h, 1):
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (rw != hw))
        prev = cur
    return round(prev[-1] / len(r), 4)


def _stats(v):
    if v is None or isinstance(v, (str, bytes, bytearray, memoryview)):
        raise ValueError(f"samples must be an iterable of numbers, got {type(v).__name__}")
    clean = []
    for x in v:
        if x is None or isinstance(x, bool):
            continue
        if not isinstance(x, (int, float)):
            continue
        try:
            fx = float(x)
        except OverflowError:
            continue
        if math.isfinite(fx):
            clean.append(fx)
    clean.sort()
    return {"n": len(clean), "p50_ms": round(clean[len(clean) // 2], 1), "max_ms": round(clean[-1], 1)} if clean else {"n": 0}


def main() -> int:
    try:
        from pipecat.frames.frames import InputAudioRawFrame, VADUserStoppedSpeakingFrame
        from pipecat.pipeline.pipeline import Pipeline
        from pipecat.tests.utils import SleepFrame, run_test

        from bus_feeder import SpeakStateBusFeeder
        from loop import StubLLM
        llm_fallback = None  # why the stub LLM is used, so a stub run is never mistaken for a real one
        try:
            from local_llm import LocalLLM, load_llm, model_available
            want = os.environ.get("VS_V2V_LLM", "llama") == "llama"
            real_llm = want and model_available()
            if not want:
                llm_fallback = "stub requested (VS_V2V_LLM != llama)"
            elif not real_llm:
                llm_fallback = "GGUF model file not found"
        except Exception as e:
            real_llm = False
            llm_fallback = f"{type(e).__name__}: {e}"
        from piper_tts import PiperTTS, load_voice, voice_available
        from speak_state_bridge import SpeakStateBridge
        from whisper_stt import FasterWhisperSTT, load_model
        from loop_profile import setting
    except Exception as e:
        return skip(PROBE, f"pipecat, faster-whisper or piper-tts not importable ({e!r})")
    if not voice_available():
        return skip(PROBE, "Piper voice .models/piper/en_US-lessac-low.onnx missing")
    raw_clip = os.environ.get("VS_PROBE_PCM")
    try:
        clip_path = _validate_path(raw_clip, "VS_PROBE_PCM") if raw_clip is not None and raw_clip != "" else os.path.join(ROOT, "fixtures", "audio", "probe_clip_24k.pcm")
    except Exception as e:
        return fail(PROBE, f"{type(e).__name__}: {e}")
    if not os.path.isfile(clip_path):
        return skip(PROBE, f"probe clip missing: {clip_path}")
    try:
        runs = _parse_runs(os.environ.get("VS_V2V_RUNS"), default=5)
        pcm = _load_pcm16(clip_path)
    except Exception as e:
        return fail(PROBE, f"{type(e).__name__}: {e}")
    _ref_env = os.environ.get("VS_V2V_REF")
    ref_text = (_ref_env.strip()[:4096] if isinstance(_ref_env, str) and _ref_env.strip() and not _has_control_chars(_ref_env)
                else _REFS.get(os.path.basename(clip_path), ""))
    paced = os.environ.get("VS_V2V_PACED") == "1"  # feed input at real time (20 ms sleep per 20 ms frame)
    step = 24000 * 2 * 20 // 1000
    # Optional VAD hangover (VS_V2V_HANGOVER_MS, 0..2000): trailing silence fed after the clip and
    # before the VAD stop frame, like a live VAD's stop delay. Lets the speculative tail run.
    _hv = (os.environ.get("VS_V2V_HANGOVER_MS") or "").strip()
    hangover_ms = int(_hv) if _hv.isascii() and _hv.isdigit() and int(_hv) <= 2000 else 0

    async def one(cold=False):
        stt, tts = FasterWhisperSTT(), PiperTTS(pace=True)
        llm = LocalLLM(cold=cold) if real_llm else StubLLM()
        bridge = SpeakStateBridge(emit=lambda e: None, mode="whisper_loop")
        feeder = SpeakStateBusFeeder(bridge)
        mark: dict = {}
        frames = []
        for j in range(0, len(pcm), step):
            frames.append(InputAudioRawFrame(audio=pcm[j:j + step], sample_rate=24000, num_channels=1))
            if paced:
                frames.append(SleepFrame(sleep=0.02))
        for _ in range(hangover_ms // 20):
            frames.append(InputAudioRawFrame(audio=bytes(step), sample_rate=24000, num_channels=1))
            if paced:
                frames.append(SleepFrame(sleep=0.02))

        async def scenario():
            try:
                for _ in range(12000 if paced else 4000):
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
                                mark["bargein_ms"] = max(0.0, (time.perf_counter() - t0) * 1000.0)
                                break
                            await asyncio.sleep(0.0005)
                        await asyncio.sleep(0.05)
                        mark["chunks_after"] = max(0, tts.chunks_pushed - before)
            finally:
                feeder.close()

        stop = VADUserStoppedSpeakingFrame()
        pipeline_task = asyncio.create_task(
            run_test(Pipeline([stt, llm, tts, bridge]), frames_to_send=frames + [stop, SleepFrame(sleep=4.0)])
        )
        feeder_task = asyncio.create_task(feeder.run())
        scenario_task = asyncio.create_task(scenario())
        tasks = (pipeline_task, feeder_task, scenario_task)
        try:
            done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_EXCEPTION)
            for task in done:
                if not task.cancelled() and task.exception() is not None:
                    feeder.close()
                    for p in pending:
                        p.cancel()
                    if pending:
                        await asyncio.gather(*pending, return_exceptions=True)
                    raise task.exception()
            if pending:
                await asyncio.gather(*pending)
        finally:
            feeder.close()
            for task in tasks:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
        res = {"commits": stt.prefix_commits, "stt_ms": stt.last_latency_ms, "transcript": (stt.transcripts or [""])[-1],
               "tts_first_audio_ms": (tts.first_audio_ms or [None])[0],
               "spec_hits": getattr(stt, "spec_hits", 0), "spec_misses": getattr(stt, "spec_misses", 0),
               "spec_reused": getattr(stt, "spec_reused", 0)}
        llm_ms = 0.0
        if real_llm:
            res["llm_ttft_ms"] = (llm.ttft_ms or [None])[0]
            res["llm_first_clause_ms"] = (llm.first_clause_ms or [None])[0]
            res["reply"] = (llm.replies or [""])[-1]
            res["reply_cut_by_bargein"] = (llm.interrupted_replies or [None])[-1]
            llm_ms = res["llm_first_clause_ms"]
        if (
            stt.last_latency_ms is not None
            and tts.first_audio_ms
            and tts.first_audio_ms[0] is not None
            and llm_ms is not None
        ):
            parts = (stt.last_latency_ms, llm_ms, tts.first_audio_ms[0])
            if all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in parts):
                try:
                    fparts = tuple(float(x) for x in parts)
                except OverflowError:
                    fparts = ()
                if len(fparts) == 3 and all(math.isfinite(x) for x in fparts):
                    total_v2v = sum(fparts)
                    if math.isfinite(total_v2v):
                        res["v2v_ms"] = max(0.0, total_v2v)
        res.update(mark)
        return res

    try:
        load_ms = {}
        for name, fn in (("stt", load_model), ("tts", load_voice)) + ((("llm", load_llm),) if real_llm else ()):
            t0 = time.perf_counter()
            fn()
            load_ms[name] = round(max(0.0, (time.perf_counter() - t0) * 1000.0), 1)
        allruns = [asyncio.run(one()) for _ in range(runs + 1)]
        first, out = allruns[0], allruns[1:]
        cold = [asyncio.run(one(cold=True)) for _ in range(runs)] if real_llm else []
    except Exception as e:
        return fail(PROBE, f"{type(e).__name__}: {e}")
    v2v = [r["v2v_ms"] for r in out if "v2v_ms" in r]
    v2v_stats = _stats(v2v)
    if not v2v_stats["n"]:
        return fail(PROBE, "no audio produced")
    return ok(PROBE, {
        "end_of_speech_to_first_audio_ms_p50": v2v_stats["p50_ms"],
        "end_of_speech_to_first_audio_ms_max": v2v_stats["max_ms"],
    }, {
        "kind": ("MEASURED LOCAL (real faster-whisper STT + real llama.cpp Qwen2.5-0.5B LLM + real Piper TTS on box CPU, recorded clip, no network)"
                 if real_llm else "MEASURED LOCAL (real faster-whisper STT + real Piper TTS on box CPU, stub LLM, recorded clip, no network)"),
        "llm_fallback_reason": llm_fallback,
        "components": {"stt": "FasterWhisperSTT", "llm": "LocalLLM" if real_llm else "StubLLM", "tts": "PiperTTS"},
        "llm": "qwen2.5-0.5b-instruct-q4_k_m.gguf (llama-cpp-python, 4 threads)" if real_llm else "echo StubLLM (0 ms)",
        "llm_ttft_ms": _stats([r["llm_ttft_ms"] for r in out if r.get("llm_ttft_ms") is not None]),
        "llm_first_clause_ms": _stats([r["llm_first_clause_ms"] for r in out if r.get("llm_first_clause_ms") is not None]),
        "input_paced": paced,
        "hangover_ms": hangover_ms,
        "spec_hits_per_run": [r.get("spec_hits", 0) for r in out],
        "spec_reused_per_run": [r.get("spec_reused", 0) for r in out],
        "input_pcm": os.path.basename(os.environ.get("VS_PROBE_PCM") or "probe_clip_24k.pcm"),
        "loop_profile": os.environ.get("VS_WHISPER_LOOP_PROFILE", "default"),
        "resolved_settings": {k: setting(k) for k in (
            "VS_WHISPER_PREFIX", "VS_WHISPER_CHUNK", "VS_LLM_STRIP_END",
            "VS_WHISPER_MODEL", "VS_WHISPER_SPEC_MS", "VS_WHISPER_SPEC_PROMOTE",
        )},
        "prefix_commits_per_run": [r.get("commits") for r in out],
        "reply": out[-1].get("reply"),
        "reply_cut_by_bargein": out[-1].get("reply_cut_by_bargein"),
        "reply_note": "the probe barges in while Piper speaks, which cancels the LLM reply, so reply is empty when the cut lands before generation ends; reply_cut_by_bargein is the text generated up to the cut",
        "cold_cache_runs": {
            "note": "same pipeline, llama.cpp KV/prompt cache cleared before each reply (system + user prompt fully re-evaluated)",
            "runs": len(cold),
            "end_of_speech_to_first_audio_ms": _stats([r["v2v_ms"] for r in cold if "v2v_ms" in r]),
            "llm_ttft_ms": _stats([r["llm_ttft_ms"] for r in cold if r.get("llm_ttft_ms") is not None]),
            "llm_first_clause_ms": _stats([r["llm_first_clause_ms"] for r in cold if r.get("llm_first_clause_ms") is not None]),
            "bargein_to_tts_stop_ms": _stats([r["bargein_ms"] for r in cold if "bargein_ms" in r]),
            "audio_chunks_after_bargein": [r.get("chunks_after") for r in cold],
            "stt_ms": _stats([r["stt_ms"] for r in cold if r.get("stt_ms") is not None]),
            "tts_first_audio_ms": _stats([r["tts_first_audio_ms"] for r in cold if r.get("tts_first_audio_ms") is not None]),
            "per_run": [{k: _safe_round(r.get(k))
                         for k in ("v2v_ms", "stt_ms", "llm_first_clause_ms", "tts_first_audio_ms", "commits")} for r in cold],
        } if cold else None,
        "per_run": [{k: _safe_round(r.get(k))
                     for k in ("v2v_ms", "stt_ms", "llm_first_clause_ms", "tts_first_audio_ms", "commits")} for r in out],
        "model_load_ms": load_ms,
        "first_turn_after_start": {
            "note": "the warm-up run: first reply after models are loaded in this process, before any other turn (what a fresh session's first answer costs, excluding model load)",
            **{k: _safe_round(first.get(k))
               for k in ("v2v_ms", "stt_ms", "llm_first_clause_ms", "tts_first_audio_ms", "bargein_ms", "chunks_after")},
        },
        "runs": len(out), "warmup_runs": 1,
        "stt_ms": _stats([r["stt_ms"] for r in out if r.get("stt_ms") is not None]),
        "tts_first_audio_ms": _stats([r["tts_first_audio_ms"] for r in out if r.get("tts_first_audio_ms") is not None]),
        "bargein_to_tts_stop_ms": _stats([r["bargein_ms"] for r in out if "bargein_ms" in r]),
        "audio_chunks_after_bargein": [r.get("chunks_after") for r in out],
        "transcript": out[-1]["transcript"],
        "reference": ref_text or None,
        "wer_per_run": [_wer(ref_text, r.get("transcript")) for r in out],
        "wer_cold_per_run": [_wer(ref_text, r.get("transcript")) for r in cold],
        "note": "v2v here = STT latency + LLM first-clause latency (0 for the stub) + Piper first-audio latency, measured by each processor; the same transcript repeats each run, so llama.cpp may reuse its prompt cache after warm-up; input frames are unpaced; TTS output paced at playback rate. Not a live mic or speaker measurement. Box shared with other agents.",
    })


if __name__ == "__main__":
    raise SystemExit(main())
