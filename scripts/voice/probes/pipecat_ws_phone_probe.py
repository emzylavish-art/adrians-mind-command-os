"""Phone-width WebSocket network & 8 kHz narrowband probe for server/pipecat/ws_server.py.

Measures real local CPU models (Silero VAD, faster-whisper tiny.en, llama.cpp Qwen2.5-0.5B,
Piper en_US-lessac-low) over a live loopback WebSocket (SingleClientWebsocketServerTransport
+ RawPcmSpeakSerializer) under:
  1. wideband_16k_clean: 16 kHz PCM16 wire, 0 ms RTT, 0% drop (baseline)
  2. narrowband_8k_clean: 8 kHz PCM16 wire (128 kbps), 0 ms RTT, 0% drop
  3. phone_4g_8k_bargein: 8 kHz PCM16 wire, simulated 40 ms +/- 15 ms one-way jitter, 2% drop, 150 ms barge-in
  4. phone_3g_8k_bargein: 8 kHz PCM16 wire, simulated 90 ms +/- 30 ms one-way jitter, 5% drop, 150 ms barge-in

Scope honesty: network RTT, jitter, and packet loss are deterministically simulated on loopback
127.0.0.1 WebSocket (not a real WAN/cellular radio link). The 8 kHz <-> 16 kHz PCM16 wire
resampling, WebSocket transport framing, and VAD/STT/LLM/TTS inference are real.
"""

from __future__ import annotations

import asyncio
import json
import math
import os
import random
import socket
import sys
import time
from collections.abc import Mapping
from pathlib import Path

import numpy as np
import websockets

ROOT = Path(__file__).resolve().parents[3]
SERVER = ROOT / "server"
for p in (SERVER / "pipecat", SERVER / "whisper_loop", SERVER / "speak_state"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from pipecat.frames.frames import EndFrame  # noqa: E402
from pipecat.pipeline.runner import WorkerRunner  # noqa: E402

import loop as wl  # noqa: E402
from ws_server import RESAMPLER_BACKEND, build_ws_worker, resample_pcm16_mono  # noqa: E402


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _has_control_chars(val: str) -> bool:
    return any(ord(ch) < 32 or ord(ch) == 127 for ch in val)


def _validate_pos_int(name: str, val: int) -> int:
    if isinstance(val, bool) or not isinstance(val, int) or val <= 0 or val > sys.maxsize:
        raise ValueError(f"{name} must be a positive int <= sys.maxsize, got {val!r}")
    return val


def _validate_finite(name: str, val: float, *, allow_zero: bool = True, max_val: float | None = None) -> float:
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
    if max_val is not None and fval > max_val:
        raise ValueError(f"{name} must be <= {max_val}, got {val!r}")
    return fval


def _load_clip_at_sr(path: Path, target_sr: int, max_secs: float = 3.2, pad_silence_s: float = 1.0) -> bytes:
    _validate_pos_int("target_sr", target_sr)
    _validate_finite("max_secs", max_secs, allow_zero=False)
    _validate_finite("pad_silence_s", pad_silence_s, allow_zero=True)
    raw = path.read_bytes()
    if len(raw) % 2:
        raw = raw[:-1]
    if not raw:
        raise ValueError(f"PCM16 clip is empty: {path}")
    src_sr = 24000
    max_samples_f = max_secs * src_sr
    if not math.isfinite(max_samples_f):
        raise ValueError(f"max_secs={max_secs!r} overflows sample count")
    max_samples_src = int(max_samples_f)
    if max_samples_src <= 0:
        raise ValueError(f"max_secs={max_secs!r} yields zero samples for {path}")
    try:
        pad_samples_f = pad_silence_s * target_sr
    except OverflowError as exc:
        raise ValueError(f"pad_silence_s={pad_silence_s!r} overflows sample count") from exc
    if not math.isfinite(pad_samples_f):
        raise ValueError(f"pad_silence_s={pad_silence_s!r} overflows sample count")
    clipped = raw[: max_samples_src * 2]
    pcm = resample_pcm16_mono(clipped, src_sr, target_sr)
    pad = np.zeros(int(pad_samples_f), dtype=np.int16).tobytes()
    return pcm + pad


async def run_profile(
    name: str,
    clip_path: Path,
    wire_sr: int,
    one_way_ms: float,
    jitter_ms: float,
    loss_pct: float,
    bargein_after_ms: float | None,
    seed: int = 142,
) -> dict:
    if not isinstance(name, str) or not name.strip() or _has_control_chars(name):
        raise ValueError(f"name must be a non-empty str without control chars, got {name!r}")
    if isinstance(seed, bool) or not isinstance(seed, int):
        raise ValueError(f"seed must be an int, got {seed!r}")
    _validate_pos_int("wire_sr", wire_sr)
    _validate_finite("one_way_ms", one_way_ms, allow_zero=True)
    _validate_finite("jitter_ms", jitter_ms, allow_zero=True)
    _validate_finite("loss_pct", loss_pct, allow_zero=True, max_val=100.0)
    if bargein_after_ms is not None:
        _validate_finite("bargein_after_ms", bargein_after_ms, allow_zero=True)
    rng = random.Random(seed)
    try:
        chunk_samples_f = wire_sr * 0.020
    except OverflowError as exc:
        raise ValueError(f"wire_sr={wire_sr!r} overflows chunk size") from exc
    if not math.isfinite(chunk_samples_f) or int(chunk_samples_f) <= 0:
        raise ValueError(f"wire_sr={wire_sr!r} yields invalid 20 ms chunk size")
    pcm_wire = _load_clip_at_sr(clip_path, target_sr=wire_sr, max_secs=3.2, pad_silence_s=1.0)
    chunk_samples = int(chunk_samples_f)  # 20 ms chunks
    chunk_bytes = chunk_samples * 2
    port = _free_port()

    events: list[tuple[float, dict]] = []

    def _emit(ev: Mapping) -> None:
        if isinstance(ev, Mapping):
            events.append((time.perf_counter(), dict(ev)))

    transport, _pipeline, worker = build_ws_worker(
        host="127.0.0.1",
        port=port,
        mode="pipecat",
        audio_in_sample_rate=wire_sr,
        audio_out_sample_rate=wire_sr,
        pipeline_sample_rate=16000,
        use_real_local=True,
        emit=_emit,
        forward_speak_events=True,
    )

    ready = asyncio.Event()

    @transport.event_handler("on_websocket_ready")
    async def _on_ready(_transport):
        ready.set()

    runner = WorkerRunner(handle_sigint=False)
    await runner.add_workers(worker)
    server_task = asyncio.create_task(runner.run())

    chunks_total = 0
    chunks_dropped = 0
    bytes_sent = 0
    first_audio_t: float | None = None
    last_audio_t: float | None = None
    bargein_sent_t: float | None = None
    interrupted_recv_t: float | None = None
    audio_bytes_before = 0
    audio_bytes_after = 0
    audio_frames_before = 0
    audio_frames_after = 0
    flushed_bytes_after = 0
    flushed_frames_after = 0
    played_bytes_after_flush = 0
    local_bargein_muted = False
    bargein_id = f"bi-{name}"
    ws_json_msgs: list[dict] = []
    send_done = asyncio.Event()

    active_exc = False
    try:
        await asyncio.wait_for(ready.wait(), timeout=10.0)
        async with websockets.connect(f"ws://127.0.0.1:{port}", max_size=None) as ws:
            async def _sender():
                nonlocal chunks_total, chunks_dropped, bytes_sent
                t0 = time.perf_counter()
                first_sent = False
                try:
                    for idx, off in enumerate(range(0, len(pcm_wire), chunk_bytes)):
                        chunk = pcm_wire[off : off + chunk_bytes]
                        chunks_total += 1
                        target = t0 + idx * 0.020
                        if jitter_ms > 0:
                            target += rng.uniform(-jitter_ms, jitter_ms) / 1000.0
                        dt = target - time.perf_counter()
                        if dt > 0:
                            await asyncio.sleep(dt)
                        if loss_pct > 0.0 and rng.random() < (loss_pct / 100.0):
                            chunks_dropped += 1
                            continue
                        if one_way_ms > 0 and not first_sent:
                            first_sent = True
                            await asyncio.sleep(one_way_ms / 1000.0)
                        try:
                            await ws.send(chunk)
                        except websockets.exceptions.ConnectionClosed:
                            break
                        bytes_sent += len(chunk)
                finally:
                    send_done.set()

            async def _receiver():
                nonlocal first_audio_t, last_audio_t, bargein_sent_t, interrupted_recv_t
                nonlocal audio_bytes_before, audio_bytes_after
                nonlocal audio_frames_before, audio_frames_after
                nonlocal flushed_bytes_after, flushed_frames_after, played_bytes_after_flush
                nonlocal local_bargein_muted
                bargein_task: asyncio.Task | None = None

                async def _fire_bargein():
                    nonlocal bargein_sent_t, local_bargein_muted
                    assert bargein_after_ms is not None
                    await asyncio.sleep(bargein_after_ms / 1000.0)
                    bargein_sent_t = time.perf_counter()
                    # Client-side instant playback flush: mute/drop in-flight wire frames
                    # until server acks {"type": "interrupted", "id": bargein_id}.
                    local_bargein_muted = True
                    try:
                        if one_way_ms > 0:
                            sim_d = max(0.0, one_way_ms + rng.uniform(-jitter_ms, jitter_ms))
                            await asyncio.sleep(sim_d / 1000.0)
                        await ws.send(json.dumps({"type": "bargein", "id": bargein_id}))
                    except BaseException:
                        bargein_sent_t = None
                        local_bargein_muted = False
                        raise

                deadline = time.perf_counter() + 18.0
                recv_exc = False
                try:
                    while time.perf_counter() < deadline:
                        try:
                            raw = await asyncio.wait_for(ws.recv(), timeout=0.35)
                        except asyncio.TimeoutError:
                            if bargein_sent_t is not None and interrupted_recv_t is not None:
                                if time.perf_counter() - interrupted_recv_t >= 0.4:
                                    break
                            elif send_done.is_set() and first_audio_t is not None and last_audio_t is not None:
                                if time.perf_counter() - last_audio_t >= 0.7:
                                    break
                            continue
                        except websockets.exceptions.ConnectionClosed:
                            break

                        now = time.perf_counter()
                        if isinstance(raw, (bytes, bytearray, memoryview)):
                            try:
                                nbytes = len(memoryview(raw).cast("B"))
                            except (BufferError, TypeError, ValueError):
                                continue
                            if first_audio_t is None:
                                first_audio_t = now
                                if bargein_after_ms is not None and bargein_task is None:
                                    bargein_task = asyncio.create_task(_fire_bargein())
                            last_audio_t = now
                            if bargein_sent_t is None:
                                audio_bytes_before += nbytes
                                audio_frames_before += 1
                            else:
                                audio_bytes_after += nbytes
                                audio_frames_after += 1
                                if local_bargein_muted:
                                    flushed_bytes_after += nbytes
                                    flushed_frames_after += 1
                                else:
                                    played_bytes_after_flush += nbytes
                        elif isinstance(raw, str):
                            try:
                                msg = json.loads(raw)
                            except (json.JSONDecodeError, TypeError):
                                continue
                            if not isinstance(msg, Mapping):
                                continue
                            msg = dict(msg)
                            ws_json_msgs.append(msg)
                            if msg.get("type") == "interrupted" and interrupted_recv_t is None:
                                msg_id = msg.get("id")
                                if msg_id == bargein_id or (msg_id is None and bargein_sent_t is not None):
                                    if one_way_ms > 0:
                                        sim_d = max(0.0, one_way_ms + rng.uniform(-jitter_ms, jitter_ms))
                                        await asyncio.sleep(sim_d / 1000.0)
                                    interrupted_recv_t = time.perf_counter()
                                    local_bargein_muted = False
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

    stt_finals = [(t, ev) for t, ev in events if ev.get("type") == "stt.final"]
    stt_final_t = stt_finals[0][0] if stt_finals else None
    transcript = stt_finals[0][1].get("text", "") if stt_finals else ""
    stt_to_first_ws_ms = (
        round(max(0.0, (first_audio_t - stt_final_t) * 1000.0), 2)
        if (first_audio_t is not None and stt_final_t is not None)
        else None
    )
    bargein_ack_ms = (
        round(max(0.0, (interrupted_recv_t - bargein_sent_t) * 1000.0), 2)
        if (interrupted_recv_t is not None and bargein_sent_t is not None)
        else None
    )
    bargein_tail_ms = round((audio_bytes_after / (2 * wire_sr)) * 1000.0, 2)
    perceived_tail_after_flush_ms = round((played_bytes_after_flush / (2 * wire_sr)) * 1000.0, 2)

    ok = bool(transcript) and first_audio_t is not None
    if bargein_after_ms is not None:
        ok = ok and interrupted_recv_t is not None

    return {
        "profile": name,
        "ok": ok,
        "wire_sample_rate": wire_sr,
        "pipeline_sample_rate": 16000,
        "simulated_network_impairment": {
            "one_way_ms": one_way_ms,
            "jitter_ms": jitter_ms,
            "loss_pct": loss_pct,
            "seed": seed,
            "note": "loopback WS with deterministic client-side impairment; not a real cellular link",
        },
        "transcript": transcript,
        "chunks_total": chunks_total,
        "chunks_dropped": chunks_dropped,
        "bytes_sent": bytes_sent,
        "stt_final_to_first_ws_audio_ms": stt_to_first_ws_ms,
        "audio_bytes_before_bargein": audio_bytes_before,
        "audio_frames_before_bargein": audio_frames_before,
        "audio_bytes_after_bargein": audio_bytes_after,
        "audio_frames_after_bargein": audio_frames_after,
        "bargein_ack_ms": bargein_ack_ms,
        "bargein_tail_audio_ms": bargein_tail_ms,
        "resampler_backend": RESAMPLER_BACKEND,
        "flushed_bytes_after_bargein": flushed_bytes_after,
        "flushed_frames_after_bargein": flushed_frames_after,
        "perceived_tail_after_flush_ms": perceived_tail_after_flush_ms,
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

    async def _run_all():
        profiles = [
            ("wideband_16k_clean", 16000, 0.0, 0.0, 0.0, None),
            ("narrowband_8k_clean", 8000, 0.0, 0.0, 0.0, None),
            ("phone_4g_8k_bargein", 8000, 40.0, 15.0, 2.0, 150.0),
            ("phone_3g_8k_bargein", 8000, 90.0, 30.0, 5.0, 150.0),
        ]
        out = {}
        for name, sr, ow, jit, loss, barge in profiles:
            out[name] = await run_profile(
                name=name,
                clip_path=clip,
                wire_sr=sr,
                one_way_ms=ow,
                jitter_ms=jit,
                loss_pct=loss,
                bargein_after_ms=barge,
            )
        return out

    raw_results = asyncio.run(_run_all())
    results = (
        {k: dict(v) if isinstance(v, Mapping) else v for k, v in raw_results.items()}
        if isinstance(raw_results, Mapping)
        else {}
    )
    payload = {
        "probe": "pipecat_ws_phone_width",
        "transport": "SingleClientWebsocketServerTransport",
        "serializer": "RawPcmSpeakSerializer",
        "mode": "pipecat",
        "clip": "fixtures/audio/probe_clip_24k.pcm (first 3.2s + 1.0s silence)",
        "preload": preload,
        "profiles": results,
        "ts_unix_ms": int(time.time() * 1000),
    }
    out_path = ROOT / "probe-results" / "pipecat_ws_phone_cycle143.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    rendered = json.dumps(payload, indent=2, allow_nan=False)
    out_path.write_text(rendered + "\n", encoding="utf-8")
    print(rendered)
    all_ok = bool(results) and all(isinstance(v, Mapping) and v.get("ok") is True for v in results.values())
    return 0 if all_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
