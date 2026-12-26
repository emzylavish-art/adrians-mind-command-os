"""Offline narrowband plural-drop probe (cycle 784).

Real faster-whisper CPU decode of the fixture clip under wideband vs 8 kHz phone-width
(24k->8k->16k soxr) input, with and without 300 ms tail padding, to tell whether the
3G "America" (for "Americans") drop is bandwidth loss or tail truncation.
Scope honesty: offline file decode, no network, echo, VAD, or live mic.
"""
from __future__ import annotations
import json, sys, time
from pathlib import Path
import numpy as np
import soxr
from faster_whisper import WhisperModel

ROOT = Path(__file__).resolve().parents[3]
MODELS = ROOT / ".models"

def load(path: Path, sr: int = 24000) -> np.ndarray:
    return np.frombuffer(path.read_bytes(), dtype=np.int16).astype(np.float32) / 32768.0

def first_pause_end(x: np.ndarray, sr: int = 16000, gap_ms: float = 250.0, thr: float = 0.01) -> int:
    """Sample index where speech before the first >= gap_ms pause (after 0.5 s) ends, like a VAD stop split."""
    hop = int(0.02 * sr)
    rms = np.array([np.sqrt(np.mean(x[i:i + hop] ** 2)) for i in range(0, len(x) - hop, hop)])
    need = int(gap_ms / 20)
    run = 0
    for k in range(int(0.5 * sr / hop), len(rms)):
        run = run + 1 if rms[k] < thr else 0
        if run >= need:
            return (k - need + 1) * hop
    return len(x)

SPLIT_AT: dict[str, float] = {}

def variants(x24: np.ndarray) -> dict[str, np.ndarray]:
    wb = soxr.resample(x24, 24000, 16000)
    nb = soxr.resample(soxr.resample(x24, 24000, 8000), 8000, 16000)
    cut = first_pause_end(wb)
    SPLIT_AT["split_s"] = round(cut / 16000, 3)
    pad = np.zeros(int(0.3 * 16000), dtype=np.float32)
    out = {"wideband": wb, "narrow8k": nb}
    for name, x in (("wideband", wb), ("narrow8k", nb)):
        seg = x[:cut]
        out[f"{name}_split"] = seg
        out[f"{name}_split_pad300"] = np.concatenate([seg, pad])
        out[f"{name}_split_tail120"] = x[:min(len(x), cut + int(0.12 * 16000))]
    return out

def hf_ratio(x: np.ndarray, sr: int = 16000) -> float:
    # share of last 400 ms energy above 4 kHz (sibilant band)
    tail = x[-int(0.4 * sr):]
    spec = np.abs(np.fft.rfft(tail)) ** 2
    f = np.fft.rfftfreq(len(tail), 1 / sr)
    tot = float(spec.sum()) or 1.0
    return round(float(spec[f >= 4000].sum()) / tot, 4)

def main() -> int:
    clip = ROOT / "fixtures" / "audio" / "probe_clip_24k.pcm"
    x24 = load(clip)
    vs = variants(x24)
    out = {"probe": "narrowband_plural", "clip": clip.name, "scope_honesty": __doc__.strip().splitlines()[-1], "results": {}}
    for model in ("tiny.en", "base.en"):
        m = WhisperModel(model, device="cpu", compute_type="int8", download_root=str(MODELS))
        for name, x in vs.items():
            for beam in (1, 5):
                t0 = time.perf_counter()
                segs, _ = m.transcribe(x, language="en", beam_size=beam, temperature=0.0, vad_filter=False)
                text = " ".join(s.text.strip() for s in segs).strip()
                out["results"][f"{model}|{name}|beam{beam}"] = {
                    "text": text, "plural_ok": "americans" in text.lower(),
                    "decode_ms": round((time.perf_counter() - t0) * 1000, 1)}
    out["split"] = dict(SPLIT_AT)
    out["tail_hf_energy_ratio_gt4k"] = {k: hf_ratio(v) for k, v in vs.items() if k.endswith("_split")}
    out["plural_ok_by_variant"] = {k: [r["plural_ok"] for kk, r in out["results"].items() if kk.split("|")[1] == k] for k in vs}
    res = ROOT / "probe-results" / "narrowband_plural_probe.json"
    res.write_text(json.dumps(out, indent=2) + "\n")
    print(json.dumps(out, indent=2))
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
