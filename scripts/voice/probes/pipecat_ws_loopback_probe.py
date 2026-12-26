"""Live loopback WebSocket duplex audio probe for Pipecat primary (ws_server.py).

Streams real speech PCM (fixtures/audio/probe_clip_24k.pcm resampled to 16 kHz mono PCM16
in 20 ms chunks) over a real ws://127.0.0.1:<port> WebSocket into Pipecat's
SingleClientWebsocketServerTransport -> Silero VAD -> faster-whisper tiny.en ->
llama.cpp Qwen2.5-0.5B -> Piper en_US-lessac-low -> SpeakStateBridge -> WebSocket client.

Measures real end-to-end WebSocket audio-in -> first TTS PCM byte out (V2V) and
real WebSocket {"type": "bargein"} cancel-to-interrupted / cancel-to-last-audio-byte
latency. No disk writes during speech; honest measured numbers only.
"""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
import json
import math
import os
import socket
import sys
import time
from pathlib import Path

import numpy as np
import websockets

ROOT = Path(__file__).resolve().parents[3]
PIPECAT_DIR = ROOT / "server" / "pipecat"
SPEAK_STATE_DIR = ROOT / "server" / "speak_state"
WHISPER_LOOP_DIR = ROOT / "server" / "whisper_loop"
for _p in (PIPECAT_DIR, SPEAK_STATE_DIR, WHISPER_LOOP_DIR):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

from pipecat.frames.frames import EndFrame  # noqa: E402
from pipecat.pipeline.runner import WorkerRunner  # noqa: E402

import loop as wl  # noqa: E402
from ws_server import build_ws_worker  # noqa: E402


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _validate_finite(name: str, val: float, *, allow_zero: bool = True) -> float:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise ValueError(f"{name} must be a finite number, got {val!r}")
    try:
        fval = float(val)
    except OverflowError as exc:
        raise ValueError(f"{name} must be a finite number, got {val!r}") from exc
    if not math.isfinite(fval):
        raise ValueError(f"{name} must be a finite number, got {val!r}")
    if (fval < 0) if allow_zero else (fval <= 0):
        op = ">= 0" if allow_zero else "> 0"
        raise ValueError(f"{name} must be {op}, got {val!r}")
    return fval


def _load_clip_16k(path: Path, max_secs: float = 3.2) -> bytes:
    """Load 24 kHz PCM16 clip, resample to 16 kHz PCM16, trim to first utterance + trailing silence."""
    _validate_finite("max_secs", max_secs, allow_zero=False)
    raw = path.read_bytes()
    if len(raw) % 2:
        raw = raw[:-1]
    if not raw:
        raise ValueError(f"PCM16 clip is empty: {path}")
    x24 = np.frombuffer(raw, dtype=np.int16).astype(np.float64)
    prod = 24000 * max_secs
    if not math.isfinite(prod):
        raise ValueError(f"max_secs={max_secs!r} overflows sample count")
    n24 = min(len(x24), int(prod))
    if n24 <= 0:
        raise ValueError(f"max_secs={max_secs!r} yields zero samples for {path}")
    x24 = x24[:n24]
    idx = np.arange(0, len(x24), 24000.0 / 16000.0)
    x16 = np.interp(idx, np.arange(len(x24)), x24)
    # Add 1.0 s of trailing silence so VAD cleanly detects end-of-utterance
    pad = np.zeros(16000, dtype=np.float64)
    out = np.clip(np.concatenate([x16, pad]), -32768, 32767).astype(np.int16)
    return out.tobytes()


async def run_one_ws_trial(
    pcm16: bytes,
    bargein_after_ms: float | None = 150.0,
    sim_one_way_ms: float = 0.0,
) -> dict:
    if not isinstance(pcm16, (bytes, bytearray, memoryview)):
        raise ValueError("pcm16 must be non-empty even-length PCM16 bytes")
    pcm16_bytes = memoryview(pcm16).cast("B").tobytes()
    if len(pcm16_bytes) == 0 or len(pcm16_bytes) % 2 != 0:
        raise ValueError("pcm16 must be non-empty even-length PCM16 bytes")
    pcm16 = pcm16_bytes
    if bargein_after_ms is not None:
        _validate_finite("bargein_after_ms", bargein_after_ms, allow_zero=True)
    _validate_finite("sim_one_way_ms", sim_one_way_ms, allow_zero=True)
    port = _free_port()
    events: list[dict] = []
    t_vad_stop: list[float] = []
    t_stt_final: list[float] = []

    def _on_event(ev: Mapping) -> None:
        if not isinstance(ev, Mapping):
            return
        now = time.perf_counter()
        ev_dict = dict(ev)
        events.append({**ev_dict, "_t": now})
        if ev_dict.get("type") == "stt.final":
            t_stt_final.append(now)

    transport, _pipeline, worker = build_ws_worker(
        host="127.0.0.1",
        port=port,
        mode="pipecat",
        audio_in_sample_rate=16000,
        audio_out_sample_rate=16000,
        use_real_local=True,
        emit=_on_event,
        forward_speak_events=True,
    )
    ready = asyncio.Event()

    @transport.event_handler("on_websocket_ready")
    async def _on_ready(_transport):
        ready.set()

    runner = WorkerRunner(handle_sigint=False)
    await runner.add_workers(worker)
    server_task = asyncio.create_task(runner.run())

    chunk_bytes = 320 * 2  # 20 ms at 16 kHz PCM16 mono
    first_audio_t: float | None = None
    last_audio_t: float | None = None
    bargein_sent_t: float | None = None
    interrupted_recv_t: float | None = None
    audio_bytes_before_bargein = 0
    audio_bytes_after_bargein = 0
    audio_frames_before = 0
    audio_frames_after = 0
    ws_json_msgs: list[dict] = []
    send_done = asyncio.Event()

    bargein_id = "bi-loopback"
    active_exc = False
    try:
        await asyncio.wait_for(ready.wait(), timeout=10.0)
        async with websockets.connect(f"ws://127.0.0.1:{port}", max_size=None) as ws:
            async def _sender():
                t0 = time.perf_counter()
                try:
                    for i in range(0, len(pcm16), chunk_bytes):
                        target = t0 + (i // chunk_bytes) * 0.020
                        if sim_one_way_ms > 0:
                            target += sim_one_way_ms / 1000.0
                        dt = target - time.perf_counter()
                        if dt > 0:
                            await asyncio.sleep(dt)
                        try:
                            await ws.send(pcm16[i : i + chunk_bytes])
                        except websockets.exceptions.ConnectionClosed:
                            break
                finally:
                    send_done.set()

            async def _receiver():
                nonlocal first_audio_t, last_audio_t, bargein_sent_t, interrupted_recv_t
                nonlocal audio_bytes_before_bargein, audio_bytes_after_bargein
                nonlocal audio_frames_before, audio_frames_after
                bargein_scheduled = False

                async def _fire_bargein():
                    nonlocal bargein_sent_t
                    assert bargein_after_ms is not None
                    await asyncio.sleep(bargein_after_ms / 1000.0)
                    bargein_sent_t = time.perf_counter()
                    try:
                        await ws.send(json.dumps({"type": "bargein", "id": bargein_id}))
                    except BaseException:
                        bargein_sent_t = None
                        raise

                bargein_task: asyncio.Task | None = None
                deadline = time.perf_counter() + 15.0
                recv_exc = False
                try:
                    while time.perf_counter() < deadline:
                        try:
                            msg = await asyncio.wait_for(ws.recv(), timeout=0.3)
                        except asyncio.TimeoutError:
                            if bargein_sent_t is not None and (time.perf_counter() - bargein_sent_t) > 0.6:
                                break
                            if bargein_after_ms is None and send_done.is_set() and first_audio_t is not None and (time.perf_counter() - (last_audio_t or first_audio_t)) > 0.8:
                                break
                            continue
                        except websockets.exceptions.ConnectionClosed:
                            break
                        now = time.perf_counter()
                        if isinstance(msg, (bytes, bytearray, memoryview)):
                            try:
                                nbytes = len(memoryview(msg).cast("B"))
                            except (BufferError, TypeError, ValueError):
                                continue
                            if first_audio_t is None:
                                first_audio_t = now
                                if bargein_after_ms is not None and not bargein_scheduled:
                                    bargein_scheduled = True
                                    bargein_task = asyncio.create_task(_fire_bargein())
                            last_audio_t = now
                            if bargein_sent_t is None:
                                audio_bytes_before_bargein += nbytes
                                audio_frames_before += 1
                            else:
                                audio_bytes_after_bargein += nbytes
                                audio_frames_after += 1
                        elif isinstance(msg, str):
                            try:
                                parsed = json.loads(msg)
                            except (json.JSONDecodeError, TypeError):
                                continue
                            if not isinstance(parsed, Mapping):
                                continue
                            parsed = dict(parsed)
                            ws_json_msgs.append(parsed)
                            if parsed.get("type") == "interrupted" and interrupted_recv_t is None:
                                msg_id = parsed.get("id")
                                if msg_id == bargein_id or (msg_id is None and bargein_sent_t is not None):
                                    interrupted_recv_t = now
                except BaseException:
                    recv_exc = True
                    raise
                finally:
                    if bargein_task is not None:
                        if not bargein_task.done():
                            bargein_task.cancel()
                        results = await asyncio.gather(bargein_task, return_exceptions=True)
                        if not recv_exc and results:
                            err = results[0]
                            if isinstance(err, BaseException) and not isinstance(
                                err, (asyncio.CancelledError, websockets.exceptions.ConnectionClosed)
                            ):
                                raise err

            sender_task = asyncio.create_task(_sender())
            recv_task = asyncio.create_task(_receiver())
            try:
                await asyncio.gather(sender_task, recv_task)
            finally:
                for task in (sender_task, recv_task):
                    if not task.done():
                        task.cancel()
                await asyncio.gather(sender_task, recv_task, return_exceptions=True)
    except BaseException:
        active_exc = True
        raise
    finally:
        try:
            await worker.queue_frame(EndFrame())
            await asyncio.wait_for(server_task, timeout=10.0)
        except BaseException:
            if not server_task.done():
                server_task.cancel()
            await asyncio.gather(server_task, return_exceptions=True)
            if not active_exc:
                raise

    stt_finals = [e.get("text", "") for e in events if e.get("type") == "stt.final"]
    stt_to_first_audio_ms = (
        round(max(0.0, (first_audio_t - t_stt_final[0]) * 1000.0), 1)
        if first_audio_t is not None and t_stt_final
        else None
    )
    bargein_ack_ms = (
        round(max(0.0, (interrupted_recv_t - bargein_sent_t) * 1000.0), 2)
        if bargein_sent_t is not None and interrupted_recv_t is not None
        else None
    )
    bargein_tail_ms = (
        round(max(0.0, (last_audio_t - bargein_sent_t) * 1000.0), 2)
        if bargein_sent_t is not None and last_audio_t is not None and last_audio_t >= bargein_sent_t
        else 0.0 if bargein_sent_t is not None else None
    )
    return {
        "ok": first_audio_t is not None and (bargein_after_ms is None or interrupted_recv_t is not None),
        "sim_one_way_ms": sim_one_way_ms,
        "bargein_after_ms": bargein_after_ms,
        "stt_finals": stt_finals,
        "stt_final_to_first_ws_audio_ms": stt_to_first_audio_ms,
        "audio_bytes_before_bargein": audio_bytes_before_bargein,
        "audio_frames_before_bargein": audio_frames_before,
        "audio_bytes_after_bargein": audio_bytes_after_bargein,
        "audio_frames_after_bargein": audio_frames_after,
        "bargein_ack_ms": bargein_ack_ms,
        "bargein_tail_audio_ms": bargein_tail_ms,
        "ws_json_types": [m.get("type") for m in ws_json_msgs],
        "fallbacks": dict(wl.FALLBACKS),
    }


def main() -> int:
    os.environ.setdefault("VS_WHISPER_LOOP_PROFILE", "fast")
    os.environ.setdefault("VS_VAD", "silero")
    os.environ.setdefault("VS_WHISPER_STT", "faster")
    os.environ.setdefault("VS_WHISPER_LLM", "llama")
    os.environ.setdefault("VS_WHISPER_TTS", "piper")

    clip = ROOT / "fixtures" / "audio" / "probe_clip_24k.pcm"
    if not clip.is_file():
        print(f"Missing fixture: {clip}", file=sys.stderr)
        return 2
    preload = wl.preload_models(parallel=True, warmup=True)
    pcm16 = _load_clip_16k(clip, max_secs=3.2)

    async def _run_all():
        t_full = await run_one_ws_trial(pcm16, bargein_after_ms=None, sim_one_way_ms=0.0)
        t_barge = await run_one_ws_trial(pcm16, bargein_after_ms=150.0, sim_one_way_ms=0.0)
        return {"full_reply": t_full, "bargein_150ms": t_barge}

    trials = asyncio.run(_run_all())
    payload = {
        "probe": "pipecat_ws_loopback",
        "transport": "SingleClientWebsocketServerTransport",
        "serializer": "RawPcmSpeakSerializer",
        "mode": "pipecat",
        "clip": "fixtures/audio/probe_clip_24k.pcm (first 3.2s resampled to 16kHz PCM16 + 1.0s silence)",
        "preload": preload,
        "trials": {k: dict(v) if isinstance(v, Mapping) else v for k, v in trials.items()} if isinstance(trials, Mapping) else trials,
        "ts_unix_ms": int(time.time() * 1000),
    }
    out_path = ROOT / "probe-results" / "pipecat_ws_loopback_cycle141.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    ok_all = bool(
        isinstance(trials, Mapping)
        and trials
        and all(isinstance(v, Mapping) and v.get("ok") is True for v in trials.values())
    )
    rendered = json.dumps(payload, indent=2, allow_nan=False)
    out_path.write_text(rendered + "\n", encoding="utf-8")
    print(rendered)
    return 0 if ok_all else 1


if __name__ == "__main__":
    raise SystemExit(main())
