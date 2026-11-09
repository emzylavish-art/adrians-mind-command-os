#!/usr/bin/env python3
"""Live xai_realtime harness: real voice-to-voice and barge-in timings.

Opens wss://api.x.ai/v1/realtime?model=grok-voice-latest (REALTIME_ENDPOINT on
main@a53ed1b src/lib/mind/voice/realtime-session.ts) ONLY when XAI_VOICE_API_KEY is
set and a recorded clip is given (VS_PROBE_PCM: raw PCM16 mono 24 kHz, the rate
main uses). It sends the same session.update as live-session.ts (server_vad, pcm
24 kHz in and out), streams the clip at real-time pace, then silence, and feeds
every server message through XaiRealtimeAdapter, so timings use the app's mapping.

Measures (wall clock on this box, includes network):
- v2v_ms: input_audio_buffer.speech_stopped -> first response.output_audio.delta
- bargein_to_cancel_sent_ms: Speak State bargein -> response.cancel returned by adapter
- cancel_to_done_ms: response.cancel sent -> response.done (or cancelled) received
- audio_after_cancel_deltas: audio deltas still received after cancel
Without key or clip it reports SKIPPED. It never prints the key and never makes up a number.
Auth note: server-side uses "Authorization: Bearer <key>" (main's browser path uses an
ephemeral client secret instead). Unverified until the key exists on the box.
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
from _common import KEY_ENV, fail, key_present, ok, skip  # noqa: E402

_ADAPTER_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "server", "xai_realtime"))
sys.path.insert(0, _ADAPTER_DIR)

PROBE = "live_xai_realtime"
ENDPOINT = os.environ.get("XAI_REALTIME_URL", "wss://api.x.ai/v1/realtime?model=grok-voice-latest")
RATE = 24000
CHUNK_MS = 20
TAIL_SILENCE_MS = 1200
BARGE_AFTER_AUDIO_MS = 300  # let the reply play this long before barging in
TIMEOUT_S = 20.0
DEFAULT_CLIP = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..",
                                            "fixtures", "audio", "probe_clip_24k.pcm"))

SESSION_UPDATE = {
    "type": "session.update",
    "session": {
        "instructions": "You are a helpful voice assistant. Keep spoken replies concise.",
        "turn_detection": {"type": "server_vad"},
        "audio": {
            "input": {"format": {"type": "audio/pcm", "rate": RATE}, "transcription": {}},
            "output": {"format": {"type": "audio/pcm", "rate": RATE}},
        },
    },
}


async def run_session(ws, pcm: bytes, clock=time.perf_counter, pace: bool = True) -> dict:
    """Drive one turn plus a barge-in over an open websocket-like object
    (async send(str), async recv() -> str). Returns raw measurements."""
    from adapter import XaiRealtimeAdapter

    adapter = XaiRealtimeAdapter(emit=lambda e: None, clock_ms=lambda: clock() * 1000.0)
    m: dict = {"server_types": {}}
    t = {}

    async def send(obj):
        await ws.send(json.dumps(obj))

    await send(SESSION_UPDATE)
    step = int(RATE * 2 * CHUNK_MS / 1000)

    async def stream():
        silence = b"\x00" * step
        for i in range(0, len(pcm), step):
            await send({"type": "input_audio_buffer.append", "audio": base64.b64encode(pcm[i:i + step]).decode()})
            if pace:
                await asyncio.sleep(CHUNK_MS / 1000)
        for _ in range(TAIL_SILENCE_MS // CHUNK_MS):
            await send({"type": "input_audio_buffer.append", "audio": base64.b64encode(silence).decode()})
            if pace:
                await asyncio.sleep(CHUNK_MS / 1000)

    streamer = asyncio.create_task(stream())
    deadline = clock() + TIMEOUT_S
    try:
        while clock() < deadline:
            try:
                raw = await asyncio.wait_for(ws.recv(), timeout=max(0.01, deadline - clock()))
            except asyncio.TimeoutError:
                break
            msg = json.loads(raw)
            typ = msg.get("type", "")
            now = clock()
            m["server_types"][typ] = m["server_types"].get(typ, 0) + 1
            if typ == "error":
                m["error"] = (msg.get("error") or {}).get("message", "realtime error")
                break
            for out in adapter.on_server_message(msg):
                await send(out)
            if typ == "input_audio_buffer.speech_stopped":
                t["speech_stopped"] = now
            if typ in ("response.output_audio.delta", "response.audio.delta"):
                t.setdefault("first_audio", now)
                if "cancel_sent" in t:
                    m["audio_after_cancel_deltas"] = m.get("audio_after_cancel_deltas", 0) + 1
                elif now - t["first_audio"] >= BARGE_AFTER_AUDIO_MS / 1000:
                    tb = clock()
                    outs = adapter.on_speak_event({"type": "bargein", "source": "probe"})
                    m["bargein_to_cancel_sent_ms"] = round((clock() - tb) * 1000.0, 4)
                    for out in outs:
                        await send(out)
                    if outs:
                        t["cancel_sent"] = clock()
            if typ in ("response.done", "response.cancelled") and "cancel_sent" in t:
                m["cancel_to_done_ms"] = round((now - t["cancel_sent"]) * 1000.0, 1)
                break
            if typ == "response.done" and "first_audio" in t and "cancel_sent" not in t:
                m["reply_finished_before_bargein"] = True
                break
    finally:
        streamer.cancel()
    if "speech_stopped" in t and "first_audio" in t:
        m["v2v_ms"] = round((t["first_audio"] - t["speech_stopped"]) * 1000.0, 1)
    m["adapter_v2v_ms"] = adapter.v2v_ms
    return m


async def _live(pcm: bytes) -> dict:
    import websockets

    headers = {"Authorization": f"Bearer {os.environ[KEY_ENV].strip()}"}
    t0 = time.perf_counter()
    try:
        ws = await websockets.connect(ENDPOINT, additional_headers=headers, open_timeout=10)
    except TypeError:  # older websockets
        ws = await websockets.connect(ENDPOINT, extra_headers=headers, open_timeout=10)
    connect_ms = round((time.perf_counter() - t0) * 1000.0, 1)
    try:
        m = await run_session(ws, pcm)
    finally:
        await ws.close()
    m["connect_ms"] = connect_ms
    return m


def main() -> int:
    clip = os.environ.get("VS_PROBE_PCM", "").strip() or DEFAULT_CLIP
    base = {"clip": os.path.relpath(clip, os.getcwd()) if os.path.isfile(clip) else None,
            "endpoint": ENDPOINT, "targets_ms": {"v2v": 1000, "bargein_cancel_to_mute": 150}}
    if not key_present():
        return skip(PROBE, f"{KEY_ENV} absent on box — live xai_realtime session not opened", base)
    if not clip or not os.path.isfile(clip):
        return skip(PROBE, "VS_PROBE_PCM (raw PCM16 mono 24 kHz speech clip) not provided — live session not opened", base)
    with open(clip, "rb") as f:
        pcm = f.read()
    try:
        m = asyncio.run(_live(pcm))
    except Exception as e:
        return fail(PROBE, f"{type(e).__name__}: {e}")
    if "error" in m:
        return fail(PROBE, m["error"])
    timings = {k: m[k] for k in ("connect_ms", "v2v_ms", "bargein_to_cancel_sent_ms", "cancel_to_done_ms") if k in m}
    return ok(PROBE, timings, {**base, "kind": "LIVE (real socket, recorded clip)", "detail": m})


if __name__ == "__main__":
    raise SystemExit(main())
