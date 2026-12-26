"""Multi-turn barge-in -> immediate Turn-2 speech recovery probe for server/pipecat/ws_server.py.

Verifies over a single live loopback WebSocket (SingleClientWebsocketServerTransport +
RawPcmSpeakSerializer) with real local CPU models (Silero VAD, faster-whisper tiny.en,
llama.cpp Qwen2.5-0.5B, Piper en_US-lessac-low):
  1. Turn 1: stream probe_clip_24k.pcm -> receive Turn-1 TTS audio over WS.
  2. Barge-in: 150 ms after first Turn-1 WS audio frame, send {"type": "bargein", "id": ...}
     and mute client playback until {"type": "interrupted", "id": ...} arrives.
  3. Immediate Turn 2: 50 ms after sending barge-in (overlapping the ack RTT, as a real
     speaker interrupting mid-reply does), stream synth_pause_clip_24k.pcm ("What is the
     weather like in Lagos") over the SAME WebSocket connection.
  4. Verify:
     - Turn-1 barge-in ack arrives with matching id.
     - Zero Turn-1 bleed: no binary audio frames arrive after interrupted ack and before
       Turn-2 tts.start / stt.final.
     - Turn 2 produces a clean stt.final transcript and outbound WS TTS audio with sub-1s
       stt_final -> first_ws_audio latency.

Runs two profiles:
  - wideband_16k_multiturn: 16 kHz PCM16 wire, 0 ms RTT, 0% drop
  - phone_4g_8k_multiturn: 8 kHz PCM16 wire, simulated 40 +/- 15 ms one-way jitter, 2% drop

Scope honesty: network RTT, jitter, and packet loss are deterministically simulated
client-side on loopback 127.0.0.1 WebSocket (not a real cellular WAN link).
"""

from __future__ import annotations

import asyncio
import json
import math
import os
import random
import socket
from collections.abc import Mapping
import sys
import time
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


def _validate_pos_int(val: int, name: str) -> int:
    if isinstance(val, bool) or not isinstance(val, int) or val <= 0 or val > sys.maxsize:
        raise ValueError(f"{name} must be a positive int <= {sys.maxsize}, got {val!r}")
    return val


def _validate_finite(
    val: float,
    name: str,
    *,
    min_val: float | None = None,
    max_val: float | None = None,
    strict_min: bool = False,
) -> float:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise ValueError(f"{name} must be a finite number, got {val!r}")
    try:
        f = float(val)
    except OverflowError as exc:
        raise ValueError(f"{name} must be a finite number, got {val!r}") from exc
    if not math.isfinite(f):
        raise ValueError(f"{name} must be a finite number, got {val!r}")
    if min_val is not None:
        if strict_min and f <= min_val:
            raise ValueError(f"{name} must be > {min_val}, got {val!r}")
        if not strict_min and f < min_val:
            raise ValueError(f"{name} must be >= {min_val}, got {val!r}")
    if max_val is not None and f > max_val:
        raise ValueError(f"{name} must be <= {max_val}, got {val!r}")
    return f


def _load_clip_at_sr(path: Path, target_sr: int, max_secs: float, pad_silence_s: float = 1.0) -> bytes:
    _validate_pos_int(target_sr, "target_sr")
    _validate_finite(max_secs, "max_secs", min_val=0.0, strict_min=True)
    _validate_finite(pad_silence_s, "pad_silence_s", min_val=0.0)
    raw = path.read_bytes()
    if len(raw) % 2:
        raw = raw[:-1]
    src_sr = 24000
    try:
        max_samples_f = float(max_secs) * src_sr
        pad_samples_f = float(pad_silence_s) * target_sr
    except OverflowError as exc:
        raise ValueError(f"clip duration parameters overflow finite bounds for {path}") from exc
    if not (math.isfinite(max_samples_f) and math.isfinite(pad_samples_f)):
        raise ValueError(f"clip duration parameters overflow finite bounds for {path}")
    max_samples_src = int(max_samples_f)
    clipped = raw[: max_samples_src * 2]
    if not clipped:
        raise ValueError(f"clip {path} is empty")
    pcm = resample_pcm16_mono(clipped, src_sr, target_sr)
    pad = np.zeros(int(pad_samples_f), dtype=np.int16).tobytes()
    return pcm + pad


async def run_multiturn_profile(
    name: str,
    clip1_path: Path,
    clip2_path: Path,
    wire_sr: int,
    one_way_ms: float,
    jitter_ms: float,
    loss_pct: float,
    bargein_after_ms: float = 150.0,
    turn2_delay_after_bargein_ms: float = 50.0,
    seed: int = 144,
) -> dict:
    if not isinstance(name, str) or not name.strip() or _has_control_chars(name):
        raise ValueError(f"name must be a non-empty str without control chars, got {name!r}")
    if isinstance(seed, bool) or not isinstance(seed, int):
        raise ValueError(f"seed must be an int, got {seed!r}")
    _validate_pos_int(wire_sr, "wire_sr")
    _validate_finite(one_way_ms, "one_way_ms", min_val=0.0)
    _validate_finite(jitter_ms, "jitter_ms", min_val=0.0)
    _validate_finite(loss_pct, "loss_pct", min_val=0.0, max_val=100.0)
    _validate_finite(bargein_after_ms, "bargein_after_ms", min_val=0.0)
    _validate_finite(turn2_delay_after_bargein_ms, "turn2_delay_after_bargein_ms", min_val=0.0)
    chunk_samples = int(wire_sr * 0.020)
    if chunk_samples <= 0:
        raise ValueError(f"wire_sr={wire_sr!r} yields invalid 20 ms chunk size")
    chunk_bytes = chunk_samples * 2
    rng = random.Random(seed)
    pcm1 = _load_clip_at_sr(clip1_path, target_sr=wire_sr, max_secs=3.2, pad_silence_s=1.0)
    # First clause of synth_pause_clip_24k.pcm ("What is the weather like in Lagos") + 1.0 s silence
    pcm2 = _load_clip_at_sr(clip2_path, target_sr=wire_sr, max_secs=2.4, pad_silence_s=1.0)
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

    bargein_id = f"bi-{name}-t1"
    bargein_sent_ev = asyncio.Event()
    turn2_send_done = asyncio.Event()
    recv_done = asyncio.Event()

    t1_first_audio_t: float | None = None
    bargein_sent_t: float | None = None
    interrupted_recv_t: float | None = None
    interrupted_ack_id: str | None = None
    t2_first_audio_t: float | None = None
    t2_last_audio_t: float | None = None

    t1_bytes_before = 0
    t1_frames_before = 0
    flushed_bytes = 0
    flushed_frames = 0
    bleed_bytes_after_ack = 0
    bleed_frames_after_ack = 0
    t2_bytes = 0
    t2_frames = 0

    local_muted = False
    t2_stt_final_seen = False
    ws_json_msgs: list[tuple[float, dict]] = []
    t1_chunks_dropped = 0
    t2_chunks_dropped = 0

    try:
        await asyncio.wait_for(ready.wait(), timeout=10.0)
        async with websockets.connect(f"ws://127.0.0.1:{port}", max_size=None) as ws:
            async def _stream_pcm(pcm: bytes, is_turn2: bool) -> tuple[int, bool]:
                dropped = 0
                t0 = time.perf_counter()
                first_sent = False
                for idx, off in enumerate(range(0, len(pcm), chunk_bytes)):
                    chunk = pcm[off : off + chunk_bytes]
                    target = t0 + idx * 0.020
                    if jitter_ms > 0:
                        target += rng.uniform(-jitter_ms, jitter_ms) / 1000.0
                    dt = target - time.perf_counter()
                    if dt > 0:
                        await asyncio.sleep(dt)
                    if loss_pct > 0.0 and rng.random() < (loss_pct / 100.0):
                        dropped += 1
                        continue
                    if one_way_ms > 0 and not first_sent:
                        first_sent = True
                        await asyncio.sleep(one_way_ms / 1000.0)
                    try:
                        await ws.send(chunk)
                    except websockets.exceptions.ConnectionClosed:
                        return dropped, False
                return dropped, True

            async def _sender():
                nonlocal t1_chunks_dropped, t2_chunks_dropped
                try:
                    t1_chunks_dropped, ok1 = await _stream_pcm(pcm1, is_turn2=False)
                    if not ok1 or recv_done.is_set():
                        return
                    # Wait until barge-in has been fired on Turn 1 (or receiver exits)
                    wait_bargein = asyncio.create_task(bargein_sent_ev.wait())
                    wait_recv_done = asyncio.create_task(recv_done.wait())
                    try:
                        done, pending = await asyncio.wait(
                            {wait_bargein, wait_recv_done},
                            timeout=10.0,
                            return_when=asyncio.FIRST_COMPLETED,
                        )
                        for p in pending:
                            p.cancel()
                        await asyncio.gather(*pending, return_exceptions=True)
                    finally:
                        for t in (wait_bargein, wait_recv_done):
                            if not t.done():
                                t.cancel()
                    if not bargein_sent_ev.is_set() or recv_done.is_set():
                        return
                    await asyncio.sleep(turn2_delay_after_bargein_ms / 1000.0)
                    if recv_done.is_set():
                        return
                    t2_chunks_dropped, _ = await _stream_pcm(pcm2, is_turn2=True)
                finally:
                    turn2_send_done.set()

            async def _receiver():
                nonlocal t1_first_audio_t, bargein_sent_t, interrupted_recv_t, interrupted_ack_id
                nonlocal t2_first_audio_t, t2_last_audio_t
                nonlocal t1_bytes_before, t1_frames_before
                nonlocal flushed_bytes, flushed_frames
                nonlocal bleed_bytes_after_ack, bleed_frames_after_ack
                nonlocal t2_bytes, t2_frames
                nonlocal local_muted, t2_stt_final_seen
                bargein_task: asyncio.Task | None = None

                async def _fire_bargein():
                    nonlocal bargein_sent_t, local_muted
                    await asyncio.sleep(bargein_after_ms / 1000.0)
                    bargein_sent_t = time.perf_counter()
                    local_muted = True
                    try:
                        if one_way_ms > 0:
                            sim_d = max(0.0, one_way_ms + rng.uniform(-jitter_ms, jitter_ms))
                            await asyncio.sleep(sim_d / 1000.0)
                        await ws.send(json.dumps({"type": "bargein", "id": bargein_id}))
                    except BaseException:
                        bargein_sent_t = None
                        local_muted = False
                        raise
                    bargein_sent_ev.set()

                deadline = time.perf_counter() + 28.0
                recv_exc = False
                try:
                    while time.perf_counter() < deadline:
                        try:
                            raw = await asyncio.wait_for(ws.recv(), timeout=0.35)
                        except asyncio.TimeoutError:
                            if turn2_send_done.is_set() and t2_first_audio_t is not None and t2_last_audio_t is not None:
                                if time.perf_counter() - t2_last_audio_t >= 0.8:
                                    break
                            continue
                        except websockets.exceptions.ConnectionClosed:
                            break

                        now = time.perf_counter()
                        if isinstance(raw, (bytes, bytearray, memoryview)):
                            try:
                                raw = memoryview(raw).cast("B")
                            except (BufferError, TypeError, ValueError):
                                continue
                            if bargein_sent_t is None:
                                if t1_first_audio_t is None:
                                    t1_first_audio_t = now
                                    bargein_task = asyncio.create_task(_fire_bargein())
                                t1_bytes_before += len(raw)
                                t1_frames_before += 1
                            elif local_muted:
                                # In-flight Turn-1 wire tail muted/flushed client-side before ack
                                flushed_bytes += len(raw)
                                flushed_frames += 1
                            else:
                                # Post-ack unmuted audio: if Turn 2 hasn't even hit stt.final yet,
                                # any binary audio frame is Turn-1 bleed!
                                stt_final_count = sum(1 for _t, ev in events if ev.get("type") == "stt.final")
                                if not t2_stt_final_seen and stt_final_count < 2:
                                    bleed_bytes_after_ack += len(raw)
                                    bleed_frames_after_ack += 1
                                else:
                                    if t2_first_audio_t is None:
                                        t2_first_audio_t = now
                                    t2_last_audio_t = now
                                    t2_bytes += len(raw)
                                    t2_frames += 1
                        elif isinstance(raw, str):
                            try:
                                msg = json.loads(raw)
                            except (json.JSONDecodeError, TypeError):
                                continue
                            if not isinstance(msg, Mapping):
                                continue
                            msg = dict(msg)
                            ws_json_msgs.append((now, msg))
                            if msg.get("type") == "stt.final" and bargein_sent_t is not None:
                                t2_stt_final_seen = True
                            if msg.get("type") == "interrupted" and interrupted_recv_t is None:
                                msg_id = msg.get("id")
                                if msg_id == bargein_id or (msg_id is None and bargein_sent_t is not None):
                                    if one_way_ms > 0:
                                        sim_d = max(0.0, one_way_ms + rng.uniform(-jitter_ms, jitter_ms))
                                        await asyncio.sleep(sim_d / 1000.0)
                                    interrupted_recv_t = time.perf_counter()
                                    interrupted_ack_id = msg.get("id")
                                    local_muted = False
                except BaseException:
                    recv_exc = True
                    raise
                finally:
                    recv_done.set()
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
    finally:
        try:
            await worker.queue_frame(EndFrame())
            await asyncio.wait_for(server_task, timeout=10.0)
        except BaseException:
            if not server_task.done():
                server_task.cancel()
            await asyncio.gather(server_task, return_exceptions=True)

    stt_finals = [(t, ev) for t, ev in events if ev.get("type") == "stt.final"]
    t1_transcript = stt_finals[0][1].get("text", "") if len(stt_finals) >= 1 else ""
    t2_transcript = stt_finals[1][1].get("text", "") if len(stt_finals) >= 2 else ""
    t1_stt_t = stt_finals[0][0] if len(stt_finals) >= 1 else None
    t2_stt_t = stt_finals[1][0] if len(stt_finals) >= 2 else None

    t1_v2v_ms = (
        round(max(0.0, (t1_first_audio_t - t1_stt_t) * 1000.0), 2)
        if (t1_first_audio_t is not None and t1_stt_t is not None)
        else None
    )
    t2_v2v_ms = (
        round(max(0.0, (t2_first_audio_t - t2_stt_t) * 1000.0), 2)
        if (t2_first_audio_t is not None and t2_stt_t is not None)
        else None
    )
    bargein_ack_ms = (
        round(max(0.0, (interrupted_recv_t - bargein_sent_t) * 1000.0), 2)
        if (interrupted_recv_t is not None and bargein_sent_t is not None)
        else None
    )
    bleed_ms = round((bleed_bytes_after_ack / (2 * wire_sr)) * 1000.0, 2)
    t2_audio_ms = round((t2_bytes / (2 * wire_sr)) * 1000.0, 2)

    ok = (
        bool(t1_transcript)
        and bool(t2_transcript)
        and interrupted_recv_t is not None
        and interrupted_ack_id == bargein_id
        and bleed_bytes_after_ack == 0
        and t2_bytes > 0
        and t2_v2v_ms is not None
        and t2_v2v_ms < 1000.0
    )

    return {
        "profile": name,
        "ok": ok,
        "wire_sample_rate": wire_sr,
        "pipeline_sample_rate": 16000,
        "resampler_backend": RESAMPLER_BACKEND,
        "simulated_network_impairment": {
            "one_way_ms": one_way_ms,
            "jitter_ms": jitter_ms,
            "loss_pct": loss_pct,
            "seed": seed,
            "note": "loopback WS with deterministic client-side impairment; not a real cellular link",
        },
        "turn1": {
            "transcript": t1_transcript,
            "chunks_dropped": t1_chunks_dropped,
            "stt_final_to_first_ws_audio_ms": t1_v2v_ms,
            "audio_bytes_before_bargein": t1_bytes_before,
            "audio_frames_before_bargein": t1_frames_before,
        },
        "bargein": {
            "id": bargein_id,
            "ack_id": interrupted_ack_id,
            "bargein_ack_ms": bargein_ack_ms,
            "flushed_bytes": flushed_bytes,
            "flushed_frames": flushed_frames,
            "turn1_bleed_bytes_after_ack": bleed_bytes_after_ack,
            "turn1_bleed_frames_after_ack": bleed_frames_after_ack,
            "turn1_bleed_ms": bleed_ms,
        },
        "turn2": {
            "transcript": t2_transcript,
            "chunks_dropped": t2_chunks_dropped,
            "stt_final_to_first_ws_audio_ms": t2_v2v_ms,
            "audio_bytes": t2_bytes,
            "audio_frames": t2_frames,
            "audio_duration_ms": t2_audio_ms,
        },
        "stt_final_count": len(stt_finals),
        "fallbacks": dict(wl.FALLBACKS),
    }


def main() -> int:
    os.environ.setdefault("VS_WHISPER_LOOP_PROFILE", "fast")
    os.environ.setdefault("VS_VAD", "silero")
    os.environ.setdefault("VS_WHISPER_STT", "faster")
    os.environ.setdefault("VS_WHISPER_LLM", "llama")
    os.environ.setdefault("VS_WHISPER_TTS", "piper")

    clip1 = ROOT / "fixtures/audio/probe_clip_24k.pcm"
    clip2 = ROOT / "fixtures/audio/synth_pause_clip_24k.pcm"
    if not clip1.is_file() or not clip2.is_file():
        print(f"Missing fixtures: {clip1} / {clip2}", file=sys.stderr)
        return 2

    preload = wl.preload_models(parallel=True, warmup=True)

    async def _run_all():
        return {
            "wideband_16k_multiturn": await run_multiturn_profile(
                name="wideband_16k_multiturn",
                clip1_path=clip1,
                clip2_path=clip2,
                wire_sr=16000,
                one_way_ms=0.0,
                jitter_ms=0.0,
                loss_pct=0.0,
            ),
            "phone_4g_8k_multiturn": await run_multiturn_profile(
                name="phone_4g_8k_multiturn",
                clip1_path=clip1,
                clip2_path=clip2,
                wire_sr=8000,
                one_way_ms=40.0,
                jitter_ms=15.0,
                loss_pct=2.0,
            ),
        }

    raw_results = asyncio.run(_run_all())
    results = {
        k: (dict(v) if isinstance(v, Mapping) else v)
        for k, v in (raw_results.items() if isinstance(raw_results, Mapping) else ())
    }
    payload = {
        "probe": "pipecat_ws_multiturn_bargein",
        "transport": "SingleClientWebsocketServerTransport",
        "serializer": "RawPcmSpeakSerializer",
        "resampler_backend": RESAMPLER_BACKEND,
        "preload": preload,
        "profiles": results,
    }
    out_path = ROOT / "probe-results" / "pipecat_ws_multiturn_bargein_cycle144.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(json.dumps(payload, indent=2, allow_nan=False))
    return 0 if results and all(isinstance(r, Mapping) and r.get("ok") is True for r in results.values()) else 1


if __name__ == "__main__":
    raise SystemExit(main())
