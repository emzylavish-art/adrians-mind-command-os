"""3G hands-free turn-1 impairment ablation (cycle 785).

Runs the real hands-free whisper_loop WS probe profile (8 kHz wire) with each simulated
3G impairment switched off in turn and dumps the exact STT input buffers
(VS_WHISPER_DUMP_DIR), to isolate what drops the turn-1 plural ("Americans" -> "America").
Scope honesty: loopback WS, real local CPU models; network and echo are simulated client-side.
"""
from __future__ import annotations
import asyncio, json, os, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import whisper_loop_ws_hands_free_probe as hfp  # noqa: E402

VARIANTS = {
    "full_3g":   dict(one_way_ms=90.0, jitter_ms=30.0, loss_pct=5.0, echo_db=-12.0),
    "no_loss":   dict(one_way_ms=90.0, jitter_ms=30.0, loss_pct=0.0, echo_db=-12.0),
    "no_jitter": dict(one_way_ms=0.0, jitter_ms=0.0, loss_pct=5.0, echo_db=-12.0),
    "no_echo":   dict(one_way_ms=90.0, jitter_ms=30.0, loss_pct=5.0, echo_db=-60.0),
    "clean_8k":  dict(one_way_ms=0.0, jitter_ms=0.0, loss_pct=0.0, echo_db=-60.0),
}


def main() -> int:
    root = hfp.ROOT
    clip1 = root / "fixtures" / "audio" / "probe_clip_24k.pcm"
    clip2 = root / "fixtures" / "audio" / "synth_pause_clip_24k.pcm"
    os.environ.setdefault("VS_WHISPER_LOOP_PROFILE", "accurate")
    for k, v in (("VS_VAD", "silero"), ("VS_WHISPER_STT", "faster"), ("VS_WHISPER_LLM", "llama"), ("VS_WHISPER_TTS", "piper")):
        os.environ.setdefault(k, v)
    hfp.wl.preload_models(parallel=True, warmup=True)
    seed = int(os.environ.get("VS_HF_SEED", "194"))
    dump_root = Path(os.environ.get("VS_ABLATION_DUMP", "/tmp/hf3g_ablation"))
    only = [x for x in os.environ.get("VS_ABLATION_ONLY", "").split(",") if x]
    summary = {}
    for name, kw in VARIANTS.items():
        if only and name not in only:
            continue
        d = dump_root / name
        os.environ["VS_WHISPER_DUMP_DIR"] = str(d)
        res = asyncio.run(hfp.run_whisper_loop_hf_profile(
            name=f"ablation_{name}", clip1_path=clip1, clip2_path=clip2, wire_sr=8000,
            bargein_after_ms=300.0, seed=seed, echo_delay_ms=40.0, rt60_ms=400.0, **kw))
        idx = d / "index.jsonl"
        dumps = [json.loads(l) for l in idx.read_text().splitlines()] if idx.is_file() else []
        texts = [x.get("transcript") for x in res.values() if isinstance(x, dict) and "transcript" in x]
        summary[name] = {"settings": kw, "passed": res.get("passed"), "turn_texts": texts,
                         "stt_dumps": dumps, "dump_dir": str(d)}
        print(json.dumps({name: summary[name]}), flush=True)
    out = root / "probe-results" / "hf3g_impairment_ablation.json"
    out.write_text(json.dumps({"probe": "hf3g_impairment_ablation", "seed": seed,
                               "loop_profile": os.environ.get("VS_WHISPER_LOOP_PROFILE"),
                               "scope_honesty": __doc__.strip().splitlines()[-1], "variants": summary}, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
