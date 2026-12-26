"""Echo guard probe: real Silero VAD (pipecat, start_secs 0.1, stop_secs 0.2) finds speech onsets in a
SYNTHETIC mic signal; at each onset EchoGuard (server/whisper_loop/echo_guard.py) checks the 200 ms
of mic before it against the bot's own playback reference. An onset passes as barge-in only if the
residual ratio is over threshold. Echo is the Piper bot clip delayed and attenuated, optionally
through a synthetic exponential-decay room response; 'barge' cases add the real JFK clip on top.
Usage: python vad_echo_guard_probe.py > probe-results/vad_echo_guard.json"""
from __future__ import annotations

import asyncio
import json
import math
import os
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "server" / "whisper_loop"))
from echo_guard import EchoGuard, NlmsEchoGuard, SR  # noqa: E402
from pipecat.audio.vad.silero import SileroVADAnalyzer  # noqa: E402
from pipecat.audio.vad.vad_analyzer import VADParams, VADState  # noqa: E402

VALID_MODES = ("onetap", "nlms", "nlms_dual")
DEFAULT_BOT_CLIP = ROOT / "fixtures" / "audio" / "synth_pause_clip_24k.pcm"
DEFAULT_USER_CLIP = ROOT / "fixtures" / "audio" / "probe_clip_24k.pcm"


def _validate_finite(val: object, name: str, *, min_val: float | None = None, positive: bool = False) -> float:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise ValueError(f"{name} must be a finite number, got {val!r}")
    try:
        f = float(val)
    except OverflowError as e:
        raise ValueError(f"{name} overflows float64: {val!r}") from e
    if not math.isfinite(f):
        raise ValueError(f"{name} must be finite, got {val!r}")
    if positive and f <= 0.0:
        raise ValueError(f"{name} must be positive, got {val!r}")
    if min_val is not None and f < min_val:
        raise ValueError(f"{name} must be >= {min_val}, got {val!r}")
    return f


def _has_control_chars(s: str) -> bool:
    return any(ord(c) < 0x20 or ord(c) == 0x7F for c in s)


def _validate_path(raw: object, name: str = "path") -> Path:
    if not isinstance(raw, (str, os.PathLike)):
        raise ValueError(f"{name} must be a path or str, got {type(raw).__name__}")
    raw_s = os.fspath(raw)
    if not isinstance(raw_s, str) or not raw_s.strip() or _has_control_chars(raw_s):
        raise ValueError(f"{name} must be a non-empty str path without ASCII control characters")
    return Path(raw_s)


def _validate_1d_audio(pcm: object, name: str = "pcm") -> np.ndarray:
    raw = np.asarray(pcm)
    if raw.dtype == np.bool_:
        raise ValueError(f"{name} must be numeric audio, not bool")
    try:
        arr = raw.astype(np.float64, copy=False)
    except (TypeError, ValueError, OverflowError) as e:
        raise ValueError(f"{name} must be a numeric 1D array") from e
    if arr.ndim != 1 or arr.size == 0 or not np.all(np.isfinite(arr)):
        raise ValueError(f"{name} must be a non-empty 1D array of finite samples")
    return arr


def load24(p: str | Path) -> np.ndarray:
    path = _validate_path(p, "path")
    if not path.is_file():
        alt = ROOT / path
        if alt.is_file():
            path = alt
        else:
            raise FileNotFoundError(f"PCM clip not found: {p}")
    raw = path.read_bytes()
    if not raw:
        raise ValueError(f"PCM clip is empty: {path}")
    if len(raw) % 2 != 0:
        raise ValueError(f"PCM clip has odd byte length ({len(raw)}): {path}")
    x = np.frombuffer(raw, dtype=np.int16).astype(np.float32)
    return np.interp(np.arange(0, len(x), 1.5), np.arange(len(x)), x)


def pink(n: int, rng: np.random.Generator, rms: float) -> np.ndarray:
    if isinstance(n, bool) or not isinstance(n, int) or n <= 0 or n > sys.maxsize:
        raise ValueError(f"n must be a positive int <= {sys.maxsize}, got {n!r}")
    if not callable(getattr(rng, "standard_normal", None)):
        raise ValueError("rng must provide a callable standard_normal method")
    target_rms = _validate_finite(rms, "rms", min_val=0.0)
    w = np.fft.rfft(rng.standard_normal(n))
    f = np.arange(len(w), dtype=np.float64)
    f[0] = 1.0
    y = np.fft.irfft(w / np.sqrt(f), n)
    peak = float(np.max(np.abs(y)))
    if peak <= 1e-12 or target_rms == 0.0:
        return np.zeros(n, dtype=np.float64)
    normed = y / peak
    unit_rms = float(np.sqrt((normed ** 2).mean()))
    if unit_rms <= 1e-12:
        return np.zeros(n, dtype=np.float64)
    return normed * (target_rms / unit_rms)


async def onsets(pcm: np.ndarray) -> list[int]:
    arr = _validate_1d_audio(pcm, "pcm")
    vad = SileroVADAnalyzer(sample_rate=SR, params=VADParams(start_secs=0.1, stop_secs=0.2))
    vad.set_sample_rate(SR)
    b = np.clip(np.rint(arr), -32768, 32767).astype(np.int16).tobytes()
    prev, on = VADState.QUIET, []
    for i in range(0, len(b) - 639, 640):
        st = await vad.analyze_audio(b[i:i + 640])
        if st == VADState.SPEAKING and prev not in (VADState.SPEAKING, VADState.STOPPING):
            on.append((i + 640) // 2)  # sample index at end of buffer
        prev = st
    return on


async def run_probe(
    mode: str | None = None,
    bot_clip: str | Path = DEFAULT_BOT_CLIP,
    user_clip: str | Path = DEFAULT_USER_CLIP,
) -> dict:
    if mode is None:
        raw_env = os.environ.get("VS_GUARD")
        if raw_env is not None and _has_control_chars(raw_env):
            raise ValueError(f"unsupported VS_GUARD mode {raw_env!r}; expected one of {VALID_MODES}")
        guard_mode = (raw_env or "").strip() or "onetap"
    else:
        if not isinstance(mode, str) or _has_control_chars(mode):
            raise ValueError(f"unsupported VS_GUARD mode {mode!r}; expected one of {VALID_MODES}")
        guard_mode = mode.strip()
    if guard_mode not in VALID_MODES:
        raise ValueError(f"unsupported VS_GUARD mode {guard_mode!r}; expected one of {VALID_MODES}")

    rng = np.random.default_rng(7)
    bot = load24(bot_clip)
    n = len(bot)
    jfk = load24(user_clip)[:n]
    jfk = np.pad(jfk, (0, n - len(jfk)))
    t = np.arange(int(0.25 * SR))
    ir_rev = rng.standard_normal(len(t)) * np.exp(-t / (0.06 * SR))
    ir_rev[0] = 4.0
    ir_norm = float(np.sqrt((ir_rev ** 2).sum()))
    if ir_norm > 0:
        ir_rev /= ir_norm

    def echo(db: float, delay_ms: float, room: bool) -> np.ndarray:
        x = np.convolve(bot, ir_rev)[:n] if room else bot
        d = int(SR * delay_ms / 1000)
        if d >= n:
            return np.zeros(n, dtype=np.float64)
        return np.concatenate([np.zeros(d), x[:n - d]]) * (10.0 ** (db / 20.0))

    cases: dict[str, np.ndarray] = {}
    for db in (-20, -6):
        for dl in (40, 120):
            cases[f"echo_{db}dB_{dl}ms"] = echo(db, dl, False)
            cases[f"echo_{db}dB_{dl}ms_pink300"] = echo(db, dl, False) + pink(n, rng, 300)
            cases[f"echo_room_{db}dB_{dl}ms"] = echo(db, dl, True)
    cases["barge_jfk_plus_echo_-12dB_40ms"] = jfk + echo(-12, 40, False)
    cases["barge_jfk_plus_room_echo_-12dB_40ms"] = jfk + echo(-12, 40, True)

    guard_meta = (
        {"type": guard_mode, "taps_ms": 400, "mu": 0.5, "window_ms": 200, "threshold": 0.5, "adapts_during_double_talk": True}
        if guard_mode in ("nlms", "nlms_dual")
        else {"type": "onetap", "window_ms": 200, "max_lag_ms": 300, "threshold": 0.5}
    )
    out = {
        "label": "MEASURED LOCAL: real Silero VAD + EchoGuard decisions on SYNTHETIC mic mixes (Piper bot voice as echo, synthetic room response, real JFK clip as the barging user). Not a real room, mic, or echo canceller.",
        "guard": guard_meta,
        "cases": {},
    }
    w = int(0.2 * SR)
    for name, mic in cases.items():
        rows = []
        if guard_mode in ("nlms", "nlms_dual"):
            ng = NlmsEchoGuard(taps_ms=400, mu=0.5, window_ms=200, dual=(guard_mode == "nlms_dual"))
            ratios: dict[int, float] = {}
            for i in range(0, n - 319, 320):
                ng.process(mic[i:i + 320], bot[i:i + 320])
                r_val = float(ng.residual_ratio())
                ratios[i + 320] = r_val if math.isfinite(r_val) else 1.0
            for s in await onsets(np.clip(mic, -32768, 32767)):
                r = ratios.get(s, 1.0)
                rows.append({"onset_ms": round(s / 16), "residual_ratio": round(r, 3), "passes_as_user": r > 0.5})
            out["cases"][name] = {"onsets": len(rows), "passed_as_user": sum(x["passes_as_user"] for x in rows), "detail": rows}
            continue
        g = EchoGuard(ref_ms=len(bot) / SR * 1000 + 50, max_lag_ms=300, lag_step_ms=1.0)
        for s in await onsets(np.clip(mic, -32768, 32767)):
            g.reset()
            seg = bot[:s]
            g.push_playback(np.clip(seg, -32768, 32767).astype(np.int16))
            r_raw = float(g.residual_ratio(mic[max(0, s - w):s])) if s >= w else 1.0
            r = r_raw if math.isfinite(r_raw) else 1.0
            rows.append({"onset_ms": round(s / 16), "residual_ratio": round(r, 3), "passes_as_user": r > 0.5})
        out["cases"][name] = {"onsets": len(rows), "passed_as_user": sum(x["passes_as_user"] for x in rows), "detail": rows}
    return out


async def main() -> int:
    out = await run_probe()
    print(json.dumps(out, indent=1, allow_nan=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
