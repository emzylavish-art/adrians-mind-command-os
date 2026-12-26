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

from collections.abc import Mapping
import asyncio
import base64
import json
import math
import os
import sys
import time
from urllib.parse import urlparse

sys.path.insert(0, os.path.dirname(__file__))
from _common import KEY_ENV, _has_bad_url_chars, auth_headers, fail, key_present, ok, redact_secret, skip  # noqa: E402

_ADAPTER_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "server", "xai_realtime"))
sys.path.insert(0, _ADAPTER_DIR)

PROBE = "live_xai_realtime"
DEFAULT_ENDPOINT = "wss://api.x.ai/v1/realtime?model=grok-voice-latest"
ENDPOINT = os.environ.get("XAI_REALTIME_URL", DEFAULT_ENDPOINT)
RATE = 24000
CHUNK_MS = 20
TAIL_SILENCE_MS = 1200
BARGE_AFTER_AUDIO_MS = 300  # let the reply play this long before barging in
TIMEOUT_S = 20.0
MAX_PCM_BYTES = RATE * 2 * 600  # 10 minutes of 24 kHz PCM16 mono
MAX_PATH_CHARS = 4096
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


def _safe_round(value: object, ndigits: int = 1) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        f = float(value)
    except (OverflowError, ValueError):
        return None
    if not math.isfinite(f):
        return None
    return round(f, ndigits)


def _safe_round_list(values: object, ndigits: int = 1) -> list[float]:
    if not isinstance(values, (list, tuple)):
        single = _safe_round(values, ndigits)
        return [single] if single is not None else []
    out: list[float] = []
    for v in values:
        r = _safe_round(v, ndigits)
        if r is not None:
            out.append(r)
    return out


def _read_clock(clock) -> float:
    raw = clock()
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise ValueError(f"clock() must return a finite number, got {raw!r}")
    try:
        val = float(raw)
    except (OverflowError, ValueError) as e:
        raise ValueError(f"clock() returned non-convertible value {raw!r}") from e
    if not math.isfinite(val):
        raise ValueError(f"clock() must return a finite float, got {raw!r}")
    return val


def _resolve_endpoint(url: str | None = None) -> str:
    raw = os.environ.get("XAI_REALTIME_URL") if url is None else url
    if raw is None:
        return DEFAULT_ENDPOINT
    if not isinstance(raw, str):
        raise ValueError(f"XAI_REALTIME_URL must be a string, got {raw!r}")
    if any(ord(c) < 0x20 or ord(c) == 0x7F for c in raw):
        raise ValueError(f"XAI_REALTIME_URL must not contain control characters, got {raw!r}")
    cleaned = raw.strip()
    if not cleaned:
        return DEFAULT_ENDPOINT
    if _has_bad_url_chars(cleaned):
        raise ValueError(f"XAI_REALTIME_URL must not contain control or whitespace characters, got {cleaned!r}")
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("ws", "wss") or not parsed.hostname:
        raise ValueError(f"XAI_REALTIME_URL must be a valid ws:// or wss:// URL, got {cleaned!r}")
    if parsed.fragment:
        raise ValueError(f"XAI_REALTIME_URL must not contain a URL fragment, got {cleaned!r}")
    try:
        port = parsed.port
    except ValueError as e:
        raise ValueError(f"XAI_REALTIME_URL has invalid port in {cleaned!r}") from e
    if port is not None and port <= 0:
        raise ValueError(f"XAI_REALTIME_URL port must be 1..65535, got {port!r}")
    return cleaned


def _validate_pcm(pcm: object) -> bytes:
    if not isinstance(pcm, (bytes, bytearray, memoryview)):
        raise ValueError(f"pcm must be bytes-like, got {type(pcm).__name__}")
    pcm_bytes = bytes(pcm)
    if len(pcm_bytes) == 0 or len(pcm_bytes) % 2 != 0:
        raise ValueError(f"pcm must be non-empty even-length PCM16 bytes, got {len(pcm_bytes)} bytes")
    if len(pcm_bytes) > MAX_PCM_BYTES:
        raise ValueError(f"pcm exceeds MAX_PCM_BYTES ({MAX_PCM_BYTES}), got {len(pcm_bytes)} bytes")
    return pcm_bytes


async def run_session(ws, pcm: bytes, clock=time.perf_counter, pace: bool = True) -> dict:
    """Drive one turn plus a barge-in over an open websocket-like object
    (async send(str), async recv() -> str). Returns raw measurements."""
    if not callable(getattr(ws, "send", None)) or not callable(getattr(ws, "recv", None)):
        raise ValueError("ws must provide callable send and recv methods")
    pcm_bytes = _validate_pcm(pcm)
    if not callable(clock):
        raise ValueError("clock must be callable")
    if not isinstance(pace, bool):
        raise ValueError(f"pace must be bool, got {pace!r}")

    start_t = _read_clock(clock)
    deadline = start_t + TIMEOUT_S
    if not math.isfinite(deadline):
        raise ValueError("clock() + TIMEOUT_S overflowed to non-finite deadline")

    from adapter import XaiRealtimeAdapter

    adapter = XaiRealtimeAdapter(emit=lambda e: None, clock_ms=lambda: _read_clock(clock) * 1000.0)
    m: dict = {"server_types": {}}
    t: dict[str, float] = {}

    def _is_ws_closed(exc: BaseException) -> bool:
        try:
            import websockets
            if isinstance(exc, websockets.exceptions.ConnectionClosed):
                return True
        except Exception:
            pass
        return type(exc).__name__.startswith("ConnectionClosed")

    async def send(obj) -> bool:
        try:
            await ws.send(json.dumps(obj))
            return True
        except Exception as exc:
            if _is_ws_closed(exc):
                return False
            raise

    if not await send(SESSION_UPDATE):
        m["closed_early"] = True
        m["adapter_v2v_ms"] = _safe_round_list(adapter.v2v_ms, 1)
        return m
    step = int(RATE * 2 * CHUNK_MS / 1000)

    async def stream():
        silence = b"\x00" * step
        for i in range(0, len(pcm_bytes), step):
            if not await send({"type": "input_audio_buffer.append", "audio": base64.b64encode(pcm_bytes[i:i + step]).decode()}):
                return
            if pace:
                await asyncio.sleep(CHUNK_MS / 1000)
        for _ in range(TAIL_SILENCE_MS // CHUNK_MS):
            if not await send({"type": "input_audio_buffer.append", "audio": base64.b64encode(silence).decode()}):
                return
            if pace:
                await asyncio.sleep(CHUNK_MS / 1000)

    streamer = asyncio.create_task(stream())
    try:
        while _read_clock(clock) < deadline:
            if streamer.done() and not streamer.cancelled() and streamer.exception() is not None:
                raise streamer.exception()
            try:
                raw = await asyncio.wait_for(ws.recv(), timeout=max(0.01, deadline - _read_clock(clock)))
            except asyncio.TimeoutError:
                break
            except Exception as exc:
                if _is_ws_closed(exc):
                    m["closed_early"] = True
                    break
                raise
            if isinstance(raw, (bytes, bytearray, memoryview)):
                try:
                    raw = bytes(raw).decode("utf-8")
                except (UnicodeDecodeError, ValueError):
                    m["ignored_frames"] = m.get("ignored_frames", 0) + 1
                    continue
            try:
                msg = json.loads(raw)
            except (json.JSONDecodeError, TypeError, ValueError):
                m["ignored_frames"] = m.get("ignored_frames", 0) + 1
                continue
            if not isinstance(msg, Mapping):
                m["ignored_frames"] = m.get("ignored_frames", 0) + 1
                continue
            raw_typ = msg.get("type", "")
            typ = raw_typ if isinstance(raw_typ, str) else ""
            now = _read_clock(clock)
            m["server_types"][typ] = m["server_types"].get(typ, 0) + 1
            if typ == "error":
                err_obj = msg.get("error")
                if isinstance(err_obj, Mapping):
                    raw_err = str(err_obj.get("message") or "realtime error")
                elif isinstance(err_obj, str) and err_obj.strip():
                    raw_err = err_obj.strip()
                else:
                    raw_err = "realtime error"
                m["error"] = redact_secret(raw_err)[:200]
                break
            send_failed = False
            for out in adapter.on_server_message(msg):
                if not await send(out):
                    m["closed_early"] = True
                    send_failed = True
                    break
            if send_failed:
                break
            if typ == "input_audio_buffer.speech_stopped" and "first_audio" not in t:
                t["speech_stopped"] = now
            raw_delta = msg.get("delta")
            if typ in ("response.output_audio.delta", "response.audio.delta") and isinstance(raw_delta, str) and raw_delta.strip():
                t.setdefault("first_audio", now)
                if "cancel_sent" in t:
                    m["audio_after_cancel_deltas"] = m.get("audio_after_cancel_deltas", 0) + 1
                elif now - t["first_audio"] >= BARGE_AFTER_AUDIO_MS / 1000:
                    tb = _read_clock(clock)
                    outs = adapter.on_speak_event({"type": "bargein", "source": "probe"})
                    barge_ms = _safe_round(max(0.0, (_read_clock(clock) - tb) * 1000.0), 4)
                    sent_cancel = True
                    for out in outs:
                        if not await send(out):
                            m["closed_early"] = True
                            sent_cancel = False
                            break
                    if not sent_cancel:
                        break
                    if outs:
                        if barge_ms is not None:
                            m["bargein_to_cancel_sent_ms"] = barge_ms
                        t["cancel_sent"] = _read_clock(clock)
            if typ in ("response.done", "response.cancelled") and "cancel_sent" in t:
                cancel_ms = _safe_round(max(0.0, (now - t["cancel_sent"]) * 1000.0), 1)
                if cancel_ms is not None:
                    m["cancel_to_done_ms"] = cancel_ms
                break
            if typ == "response.done" and "first_audio" in t and "cancel_sent" not in t:
                m["reply_finished_before_bargein"] = True
                break
    finally:
        streamer_err: BaseException | None = None
        if streamer.done() and not streamer.cancelled():
            streamer_err = streamer.exception()
        if not streamer.done():
            streamer.cancel()
        try:
            await streamer
        except asyncio.CancelledError:
            pass
        except Exception as exc:
            if streamer_err is None:
                streamer_err = exc
        if streamer_err is not None and sys.exc_info()[0] is None:
            raise streamer_err
    if "speech_stopped" in t and "first_audio" in t:
        v2v_ms = _safe_round(max(0.0, (t["first_audio"] - t["speech_stopped"]) * 1000.0), 1)
        if v2v_ms is not None:
            m["v2v_ms"] = v2v_ms
    m["adapter_v2v_ms"] = _safe_round_list(adapter.v2v_ms, 1)
    return m


async def _live(pcm: bytes, endpoint: str | None = None) -> dict:
    pcm_bytes = _validate_pcm(pcm)
    resolved = _resolve_endpoint(endpoint)
    headers = {"Authorization": auth_headers()["Authorization"]}
    import websockets

    t0 = time.perf_counter()
    try:
        ws = await websockets.connect(resolved, additional_headers=headers, open_timeout=10)
    except TypeError:  # older websockets
        ws = await websockets.connect(resolved, extra_headers=headers, open_timeout=10)
    connect_ms = _safe_round(max(0.0, (time.perf_counter() - t0) * 1000.0), 1)
    try:
        m = await run_session(ws, pcm_bytes)
    finally:
        try:
            await ws.close()
        except Exception:
            pass
    if connect_ms is not None:
        m["connect_ms"] = connect_ms
    return m


def main() -> int:
    try:
        endpoint = _resolve_endpoint()
    except ValueError as e:
        return fail(PROBE, f"ValueError: {e}")
    raw_clip = os.environ.get("VS_PROBE_PCM", "")
    if any(ord(c) < 0x20 or ord(c) == 0x7F for c in raw_clip):
        return fail(PROBE, "VS_PROBE_PCM must not contain control characters")
    clip = raw_clip.strip() or DEFAULT_CLIP
    if len(clip) > MAX_PATH_CHARS:
        return fail(PROBE, f"VS_PROBE_PCM exceeds MAX_PATH_CHARS ({MAX_PATH_CHARS})")
    try:
        clip_exists = os.path.isfile(clip)
    except OSError as e:
        return fail(PROBE, f"OSError: {e}")
    base = {"clip": os.path.relpath(clip, os.getcwd()) if clip_exists else None,
            "endpoint": endpoint, "targets_ms": {"v2v": 1000, "bargein_cancel_to_mute": 150}}
    if not key_present():
        return skip(PROBE, f"{KEY_ENV} absent on box — live xai_realtime session not opened", base)
    if not clip or not clip_exists:
        return skip(PROBE, "VS_PROBE_PCM (raw PCM16 mono 24 kHz speech clip) not provided — live session not opened", base)
    try:
        clip_size = os.path.getsize(clip)
        if clip_size > MAX_PCM_BYTES:
            return fail(PROBE, f"VS_PROBE_PCM exceeds MAX_PCM_BYTES ({MAX_PCM_BYTES}), got {clip_size} bytes")
        with open(clip, "rb") as f:
            pcm = f.read(MAX_PCM_BYTES + 1)
    except OSError as e:
        return fail(PROBE, f"OSError: {e}")
    if len(pcm) > MAX_PCM_BYTES:
        return fail(PROBE, f"VS_PROBE_PCM exceeds MAX_PCM_BYTES ({MAX_PCM_BYTES}), got >{MAX_PCM_BYTES} bytes")
    if len(pcm) == 0 or len(pcm) % 2 != 0:
        return fail(PROBE, f"VS_PROBE_PCM must be non-empty even-length PCM16 bytes, got {len(pcm)} bytes")
    try:
        m = asyncio.run(_live(pcm, endpoint=endpoint))
    except Exception as e:
        return fail(PROBE, redact_secret(f"{type(e).__name__}: {e}"))
    if not isinstance(m, Mapping):
        return fail(PROBE, f"invalid live session result: {type(m).__name__}")
    if "error" in m:
        return fail(PROBE, redact_secret(str(m["error"])))
    if "v2v_ms" not in m:
        if m.get("closed_early"):
            return fail(PROBE, "websocket closed before voice-to-voice measurement completed")
        return fail(PROBE, "session ended before voice-to-voice measurement completed")
    timings = {}
    for k in ("connect_ms", "v2v_ms", "bargein_to_cancel_sent_ms", "cancel_to_done_ms"):
        if k in m:
            val = _safe_round(m[k], 4)
            if val is None or val < 0:
                return fail(PROBE, f"invalid {k} measurement: {m[k]!r}")
            timings[k] = val
    return ok(PROBE, timings, {**base, "kind": "LIVE (real socket, recorded clip)", "detail": m})


if __name__ == "__main__":
    raise SystemExit(main())
