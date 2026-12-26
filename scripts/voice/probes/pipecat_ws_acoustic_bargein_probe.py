"""Multi-turn ACOUSTIC barge-in probe over server/pipecat/ws_server.py (no JSON bargein frame).

Verifies hands-free acoustic barge-in over a single live loopback WebSocket with real local
CPU models (Silero VAD, faster-whisper tiny.en, llama.cpp Qwen2.5-0.5B, Piper en_US-lessac-low)
and EchoCancelIn (VS_ECHO_GUARD=mdf):

  Case 1 — echo_only_no_false_bargein:
    - Full-duplex 20 ms client loop: streams Turn 1 (probe_clip_24k.pcm) + continuous
      simulated acoustic echo (-12 dB, 40 ms delay) of all outbound Turn-1 WS TTS audio,
      with 0 Turn-2 user speech and NO JSON bargein frame.
    - Verify: EchoCancelIn suppresses the echo -> 0 false acoustic barge-ins, 0 phantom
      turns, and Turn 1 completes cleanly.

  Case 2 — acoustic_bargein_turn2_recovery:
    - Full-duplex 20 ms client loop: streams Turn 1 + continuous simulated acoustic echo
      (-12 dB, 40 ms delay) of outbound Turn-1 WS TTS audio.
    - 400 ms after first Turn-1 WS audio frame, mixes Turn-2 user speech
      (synth_pause_clip_24k.pcm, "What is the weather like in Lagos?") onto the echo in
      the mic WS stream — with NO explicit JSON bargein control frame.
    - When {"type": "interrupted", "source": "acoustic"} arrives from server, mutes client
      Turn-1 speaker playback (stopping echo) and finishes streaming Turn 2 + 1.0 s silence.
    - Verify:
      * Server emits {"type": "interrupted", "source": "acoustic"} via AcousticBargeIn.
      * Zero Turn-1 bleed after acoustic interrupted ack.
      * Turn 2 produces clean stt.final transcript and outbound WS TTS audio (<1s V2V).

Scope honesty: runs on loopback 127.0.0.1 WebSocket with simulated linear -12 dB / 40 ms
acoustic echo coupling (not a real room, speaker, or microphone), and Turn 2 uses synthetic
Piper speech (synth_pause_clip_24k.pcm).
"""

from __future__ import annotations

import asyncio
import collections
import json
import math
import os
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


def _validate_finite(name: str, val: float, *, allow_zero: bool = True, allow_negative: bool = False) -> float:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise ValueError(f"{name} must be a finite number, got {val!r}")
    try:
        fval = float(val)
    except OverflowError as exc:
        raise ValueError(f"{name} must be a finite number, got {val!r}") from exc
    if not math.isfinite(fval):
        raise ValueError(f"{name} must be a finite number, got {val!r}")
    if not allow_negative and ((fval < 0) if allow_zero else (fval <= 0)):
        op = ">= 0" if allow_zero else "> 0"
        raise ValueError(f"{name} must be {op}, got {val!r}")
    return fval


def _load_clip_16k_f32(path: Path, max_secs: float, pad_silence_s: float = 1.0) -> np.ndarray:
    _validate_finite("max_secs", max_secs, allow_zero=False)
    _validate_finite("pad_silence_s", pad_silence_s, allow_zero=True)
    raw = path.read_bytes()
    if len(raw) % 2:
        raw = raw[:-1]
    if not raw:
        raise ValueError(f"PCM16 clip is empty: {path}")
    src_sr = 24000
    try:
        max_samples_f = float(max_secs) * src_sr
        pad_samples_f = float(pad_silence_s) * 16000
    except OverflowError as exc:
        raise ValueError(f"clip duration parameters overflow finite bounds for {path}") from exc
    if not (math.isfinite(max_samples_f) and math.isfinite(pad_samples_f)):
        raise ValueError(f"clip duration parameters overflow finite bounds for {path}")
    max_samples = int(max_samples_f)
    if max_samples <= 0:
        raise ValueError(f"max_secs={max_secs!r} yields zero samples for {path}")
    clipped = raw[: max_samples * 2]
    pcm = resample_pcm16_mono(clipped, src_sr, 16000)
    samples = np.frombuffer(pcm, dtype=np.int16).astype(np.float32)
    pad = np.zeros(int(pad_samples_f), dtype=np.float32)
    return np.concatenate([samples, pad])


async def run_case(
    name: str,
    clip1: np.ndarray,
    clip2: np.ndarray | None,
    echo_db: float = -12.0,
    echo_delay_ms: float = 40.0,
    bargein_after_ms: float = 400.0,
) -> dict:
    if not isinstance(name, str) or not name.strip() or _has_control_chars(name):
        raise ValueError(f"name must be a non-empty string without control chars, got {name!r}")
    if len(clip1) == 0 or not np.all(np.isfinite(clip1)):
        raise ValueError("clip1 must be a non-empty finite numpy array")
    if clip2 is not None and (len(clip2) == 0 or not np.all(np.isfinite(clip2))):
        raise ValueError("clip2 must be a non-empty finite numpy array when provided")
    _validate_finite("echo_db", echo_db, allow_negative=True)
    _validate_finite("echo_delay_ms", echo_delay_ms, allow_zero=True)
    _validate_finite("bargein_after_ms", bargein_after_ms, allow_zero=True)
    port = _free_port()
    events: list[dict] = []
    sr = 16000
    chunk_ms = 20
    chunk_samples = sr * chunk_ms // 1000
    try:
        echo_gain = 10.0 ** (float(echo_db) / 20.0)
        delay_samples_f = sr * float(echo_delay_ms) / 1000.0
    except OverflowError as exc:
        raise ValueError("echo parameters overflow finite bounds") from exc
    if not (math.isfinite(echo_gain) and math.isfinite(delay_samples_f)):
        raise ValueError("echo parameters overflow finite bounds")
    delay_samples = int(delay_samples_f)

    def _emit(ev: Mapping) -> None:
        if isinstance(ev, Mapping):
            events.append(dict(ev))

    transport, pipeline, worker = build_ws_worker(
        host="127.0.0.1",
        port=port,
        mode="pipecat",
        audio_in_sample_rate=sr,
        audio_out_sample_rate=sr,
        pipeline_sample_rate=sr,
        use_real_local=True,
        hands_free=True,
        emit=_emit,
        forward_speak_events=True,
    )
    ec_proc = next((p for p in pipeline._processors if type(p).__name__ == "EchoCancelIn"), None)
    ready = asyncio.Event()

    @transport.event_handler("on_websocket_ready")
    async def _on_ready(_t):
        ready.set()

    runner = WorkerRunner(handle_sigint=False)
    await runner.add_workers(worker)
    server_task = asyncio.create_task(runner.run())

    # Full-duplex shared state
    t1_first_audio_t: float | None = None
    t2_speech_start_t: float | None = None
    acoustic_inter_t: float | None = None
    acoustic_inter_count = 0
    speaker_muted = False

    turn1_stt_text: str | None = None
    turn1_audio_bytes = 0
    turn1_bleed_after_ack = 0

    turn2_stt_final_t: float | None = None
    turn2_stt_text: str | None = None
    turn2_first_audio_t: float | None = None
    turn2_audio_bytes = 0
    turn2_audio_frames = 0
    in_turn2_phase = False
    t2_done = asyncio.Event()
    last_t1_audio_t: float | None = None

    echo_buf = collections.deque([0.0] * delay_samples)
    echo_pending = collections.deque()
    recv_done = asyncio.Event()

    try:
        await asyncio.wait_for(ready.wait(), timeout=10.0)
        async with websockets.connect(f"ws://127.0.0.1:{port}", max_size=None) as ws:
            async def receiver():
                nonlocal t1_first_audio_t, acoustic_inter_t, acoustic_inter_count
                nonlocal speaker_muted, turn1_audio_bytes, turn1_bleed_after_ack
                nonlocal turn2_audio_bytes, turn2_audio_frames, turn2_stt_final_t
                nonlocal turn2_stt_text, turn2_first_audio_t, turn1_stt_text
                nonlocal in_turn2_phase, last_t1_audio_t
                try:
                    async for msg in ws:
                        now = time.perf_counter()
                        if isinstance(msg, (bytes, bytearray, memoryview)):
                            try:
                                raw_bytes = memoryview(msg).cast("B").tobytes()
                            except (BufferError, TypeError, ValueError):
                                continue
                            if not in_turn2_phase:
                                if not speaker_muted:
                                    even_bytes = raw_bytes[:-1] if len(raw_bytes) % 2 else raw_bytes
                                    if even_bytes:
                                        samples = np.frombuffer(even_bytes, dtype=np.int16).astype(np.float32)
                                        echo_pending.extend(samples.tolist())
                                if t1_first_audio_t is None:
                                    t1_first_audio_t = now
                                last_t1_audio_t = now
                                if acoustic_inter_t is not None:
                                    turn1_bleed_after_ack += len(raw_bytes)
                                else:
                                    turn1_audio_bytes += len(raw_bytes)
                            else:
                                if turn2_stt_final_t is not None:
                                    if turn2_first_audio_t is None:
                                        turn2_first_audio_t = now
                                    turn2_audio_bytes += len(raw_bytes)
                                    turn2_audio_frames += 1
                        else:
                            try:
                                data = json.loads(msg)
                            except (json.JSONDecodeError, TypeError):
                                continue
                            if not isinstance(data, Mapping):
                                continue
                            data = dict(data)
                            mtype = data.get("type")
                            if mtype == "interrupted" and data.get("source") == "acoustic":
                                acoustic_inter_count += 1
                                if acoustic_inter_t is None and t2_speech_start_t is not None:
                                    acoustic_inter_t = now
                                    speaker_muted = True
                                    echo_pending.clear()
                            elif mtype == "stt.final":
                                if turn1_stt_text is None:
                                    turn1_stt_text = data.get("text")
                                elif clip2 is None:
                                    if turn2_stt_text is None:
                                        turn2_stt_text = data.get("text")
                                elif turn2_stt_final_t is None and t2_speech_start_t is not None:
                                    turn2_stt_final_t = now
                                    turn2_stt_text = data.get("text")
                                    in_turn2_phase = True
                            elif mtype == "tts.end" and in_turn2_phase and turn2_audio_bytes > 0:
                                t2_done.set()
                except websockets.ConnectionClosed:
                    pass
                finally:
                    recv_done.set()

            recv_task = asyncio.create_task(receiver())
            try:

                # Continuous full-duplex 20 ms mic + speaker-echo loop
                t_base = time.perf_counter()
                tick = 0
                c1_pos = 0
                c2_pos = 0
                c2_active = False

                while True:
                    if recv_task.done():
                        break
                    now = time.perf_counter()
                    # Trigger Turn-2 user speech bargein_after_ms after Turn-1 audio starts
                    if (
                        clip2 is not None
                        and not c2_active
                        and t1_first_audio_t is not None
                        and (now - t1_first_audio_t) * 1000.0 >= bargein_after_ms
                    ):
                        c2_active = True
                        t2_speech_start_t = now

                    # Build 20 ms user mic component
                    user_chunk = np.zeros(chunk_samples, dtype=np.float32)
                    if c1_pos < len(clip1):
                        end = min(c1_pos + chunk_samples, len(clip1))
                        user_chunk[: end - c1_pos] += clip1[c1_pos:end]
                        c1_pos = end
                    if c2_active and clip2 is not None and c2_pos < len(clip2):
                        end = min(c2_pos + chunk_samples, len(clip2))
                        user_chunk[: end - c2_pos] += clip2[c2_pos:end]
                        c2_pos = end

                    # Build 20 ms continuous speaker-to-mic acoustic echo component
                    echo_chunk = np.zeros(chunk_samples, dtype=np.float32)
                    for i in range(chunk_samples):
                        s = echo_pending.popleft() if (echo_pending and not speaker_muted) else 0.0
                        echo_buf.append(s)
                        echo_chunk[i] = echo_buf.popleft() * echo_gain

                    mix = np.clip(np.rint(user_chunk + echo_chunk), -32768, 32767).astype(np.int16).tobytes()
                    try:
                        await ws.send(mix)
                    except websockets.ConnectionClosed:
                        break

                    tick += 1
                    target = t_base + tick * (chunk_ms / 1000.0)
                    dt = target - time.perf_counter()
                    if dt > 0:
                        await asyncio.sleep(dt)

                    # Stop conditions
                    if clip2 is None:
                        # Wait until Turn 1 finished playing + 0.8 s quiet tail (or 12 s cap)
                        if (
                            t1_first_audio_t is not None
                            and last_t1_audio_t is not None
                            and not echo_pending
                            and (time.perf_counter() - last_t1_audio_t) >= 0.8
                        ):
                            break
                        if tick * chunk_ms >= 12000:
                            break
                    else:
                        if c2_active and c2_pos >= len(clip2):
                            # Finish waiting for Turn 2 TTS audio (wake immediately if receiver exits)
                            if not t2_done.is_set() and not recv_done.is_set():
                                t2_wait = asyncio.create_task(t2_done.wait())
                                rd_wait = asyncio.create_task(recv_done.wait())
                                try:
                                    await asyncio.wait(
                                        {t2_wait, rd_wait},
                                        timeout=12.0,
                                        return_when=asyncio.FIRST_COMPLETED,
                                    )
                                finally:
                                    for wt in (t2_wait, rd_wait):
                                        if not wt.done():
                                            wt.cancel()
                                    await asyncio.gather(t2_wait, rd_wait, return_exceptions=True)
                            if not recv_done.is_set():
                                await asyncio.sleep(0.3)
                            break
                        if tick * chunk_ms >= 15000:
                            break


                if recv_task.done() and not recv_task.cancelled():
                    recv_exc = recv_task.exception()
                    if recv_exc is not None:
                        raise recv_exc
            finally:
                if not recv_task.done():
                    recv_task.cancel()
                await asyncio.gather(recv_task, return_exceptions=True)
    finally:
        try:
            await worker.queue_frame(EndFrame())
            await asyncio.wait_for(server_task, timeout=10.0)
        except BaseException:
            if not server_task.done():
                server_task.cancel()
            await asyncio.gather(server_task, return_exceptions=True)

    leading_silence_ms = 0.0
    if clip2 is not None and len(clip2) > 0:
        for off in range(0, len(clip2), chunk_samples):
            frame = clip2[off : off + chunk_samples]
            if len(frame) and float(np.sqrt(np.mean(frame * frame))) >= 300.0:
                leading_silence_ms = round(off * 1000.0 / sr, 2)
                break
    detect_ms = (
        round(max(0.0, (acoustic_inter_t - t2_speech_start_t) * 1000.0), 2)
        if (acoustic_inter_t is not None and t2_speech_start_t is not None)
        else None
    )
    detect_from_onset_ms = (
        round(detect_ms - leading_silence_ms, 2)
        if detect_ms is not None
        else None
    )
    t2_v2v_ms = (
        round(max(0.0, (turn2_first_audio_t - turn2_stt_final_t) * 1000.0), 2)
        if (turn2_first_audio_t is not None and turn2_stt_final_t is not None)
        else None
    )

    if clip2 is None:
        ok = (
            turn1_audio_bytes > 0
            and acoustic_inter_count == 0
            and turn2_stt_text is None
        )
    else:
        ok = (
            turn1_audio_bytes > 0
            and acoustic_inter_count >= 1
            and (detect_from_onset_ms is not None and detect_from_onset_ms >= 50.0 and detect_from_onset_ms < 800.0)
            and turn1_bleed_after_ack == 0
            and bool(turn2_stt_text)
            and "lagos" in (turn2_stt_text or "").lower()
            and turn2_audio_bytes > 0
            and (t2_v2v_ms is not None and 0.0 <= t2_v2v_ms < 1000.0)
        )

    ec_stats = {}
    if ec_proc is not None:
        ec_stats = {
            "frames": ec_proc.frames,
            "level_gated": ec_proc.level_gated,
            "level_unlocked_frames": ec_proc.level_unlocked_frames,
            "suppressed": ec_proc.suppressed,
            "clamped": ec_proc.clamped,
        }

    return {
        "name": name,
        "ok": ok,
        "echo_db": echo_db,
        "echo_delay_ms": echo_delay_ms,
        "turn1_stt_text": turn1_stt_text,
        "turn1_audio_bytes": turn1_audio_bytes,
        "acoustic_interrupted_count": acoustic_inter_count,
        "turn2_clip_leading_silence_ms": leading_silence_ms if clip2 is not None else None,
        "acoustic_bargein_detect_ms": detect_ms,
        "acoustic_bargein_from_speech_onset_ms": detect_from_onset_ms,
        "turn1_bleed_after_ack_bytes": turn1_bleed_after_ack,
        "turn2_stt_text": turn2_stt_text,
        "turn2_stt_final_to_first_ws_audio_ms": t2_v2v_ms,
        "turn2_audio_bytes": turn2_audio_bytes,
        "turn2_audio_frames": turn2_audio_frames,
        "echo_cancel": ec_stats,
    }


async def main() -> None:
    os.environ["VS_VAD"] = "silero"
    os.environ["VS_WHISPER_STT"] = "faster"
    os.environ["VS_WHISPER_MODEL"] = "tiny.en"
    os.environ["VS_WHISPER_LLM"] = "llama"
    os.environ["VS_WHISPER_TTS"] = "piper"
    # Clear any ambient VS_ECHO_* / VS_ACOUSTIC_* overrides so hands_free=True preset is exercised end-to-end
    for k in [k for k in os.environ if k.startswith(("VS_ECHO_", "VS_ACOUSTIC_"))]:
        del os.environ[k]

    clip1_path = ROOT / "fixtures/audio/probe_clip_24k.pcm"
    clip2_path = ROOT / "fixtures/audio/synth_pause_clip_24k.pcm"
    if not clip1_path.is_file() or not clip2_path.is_file():
        print(f"Missing fixtures: {clip1_path} / {clip2_path}", file=sys.stderr)
        sys.exit(2)

    preload = wl.preload_models(parallel=True, warmup=True)
    clip1 = _load_clip_16k_f32(clip1_path, max_secs=3.2, pad_silence_s=1.0)
    clip2 = _load_clip_16k_f32(clip2_path, max_secs=2.4, pad_silence_s=1.0)

    raw_c1 = await run_case("echo_only_no_false_bargein", clip1, None)
    raw_c2 = await run_case("acoustic_bargein_turn2_recovery", clip1, clip2)
    c1 = dict(raw_c1) if isinstance(raw_c1, Mapping) else raw_c1
    c2 = dict(raw_c2) if isinstance(raw_c2, Mapping) else raw_c2
    all_ok = (
        isinstance(c1, Mapping)
        and isinstance(c2, Mapping)
        and c1.get("ok") is True
        and c2.get("ok") is True
    )

    result = {
        "label": "MEASURED LOCAL: real local CPU models + EchoCancelIn(mdf) + Silero VAD + AcousticBargeIn over live loopback 127.0.0.1 WebSocket with simulated linear -12 dB / 40 ms echo coupling (not a real room/speaker/mic).",
        "resampler_backend": RESAMPLER_BACKEND,
        "preload": preload,
        "fallbacks": dict(wl.FALLBACKS),
        "ok": all_ok,
        "cases": [c1, c2],
    }
    out_path = ROOT / "probe-results/pipecat_ws_acoustic_bargein_cycle145.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    rendered = json.dumps(result, indent=2, allow_nan=False)
    out_path.write_text(rendered + "\n", encoding="utf-8")
    print(rendered)
    if not result["ok"]:
        sys.exit(1)


if __name__ == "__main__":
    asyncio.run(main())
