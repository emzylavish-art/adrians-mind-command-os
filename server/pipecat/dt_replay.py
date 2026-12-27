"""Cycle 859: replay logged per-frame dt_rms spans (VS-BARGEIN dt_span_vals, cycle 858) through AcousticBargeIn.

Usage: python dt_replay.py <probe.out> [ENV=VAL ...]
Each speaking span is fed frame by frame (-1 = frame had no dt_rms) into a fresh AcousticBargeIn built
exactly as ws_server builds it (default args, env-driven), with the bot marked speaking. Prints per-span
dt_fast barge-in count and peak-floor holds, so a recorded echo false barge-in becomes a regression check.
"""
from __future__ import annotations

import asyncio
import os
import re
import sys

_VALS_RE = re.compile(r"VS-BARGEIN dt_span_vals ([-0-9,]*)")


def parse_span_vals(text: str) -> list[list[float | None]]:
    spans: list[list[float | None]] = []
    for line in text.splitlines():
        m = _VALS_RE.search(line)
        if not m:
            continue
        spans.append([None if int(x) < 0 else float(x) for x in m.group(1).split(",") if x])
    return spans


async def _replay_span(vals: list[float | None]) -> dict:
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection
    from ws_server import AcousticBargeIn, BotSpeechMonitor

    mon = BotSpeechMonitor()
    mon.speaking = True
    bi = AcousticBargeIn(mon)

    async def _drop(frame, direction=FrameDirection.DOWNSTREAM):
        return None

    bi.push_frame = _drop  # type: ignore[method-assign]
    first_fire = None
    for i, v in enumerate(vals):
        f = InputAudioRawFrame(audio=b"\x00\x00" * 320, sample_rate=16000, num_channels=1)
        if v is not None:
            f.metadata["vs_dt_rms"] = v
        before = bi.fast_dt_bargeins
        await bi.process_frame(f, FrameDirection.DOWNSTREAM)
        if bi.fast_dt_bargeins > before and first_fire is None:
            first_fire = i
        if not mon.speaking:
            break
    return {
        "frames": len(vals),
        "peak": max((v for v in vals if v is not None), default=0.0),
        "dt_fast_bargeins": bi.fast_dt_bargeins,
        "peak_suppressed": getattr(bi, "fast_dt_peak_suppressed", 0),
        "first_fire_frame": first_fire,
    }


def replay_text(text: str, env: dict[str, str] | None = None) -> list[dict]:
    """Replay with the hands-free profile ws_server applies (apply_hands_free_echo_defaults) plus env overrides."""
    from ws_server import apply_hands_free_echo_defaults

    eff = dict(os.environ)
    eff.update(env or {})
    apply_hands_free_echo_defaults(eff)
    saved = {k: os.environ.get(k) for k in eff}
    try:
        for k, v in eff.items():
            os.environ[k] = v
        return [asyncio.run(_replay_span(s)) for s in parse_span_vals(text)]
    finally:
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


if __name__ == "__main__":
    env = dict(a.split("=", 1) for a in sys.argv[2:])
    for i, r in enumerate(replay_text(open(sys.argv[1]).read(), env)):
        print(i, r)
