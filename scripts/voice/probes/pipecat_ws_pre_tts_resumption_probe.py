"""Pre-TTS LocalLLM speech-resumption loopback WS probe for server/pipecat/ws_server.py.

Verifies over a single live loopback WebSocket (SingleClientWebsocketServerTransport +
RawPcmSpeakSerializer) with real local CPU models (Silero VAD, faster-whisper tiny.en,
llama.cpp Qwen2.5-0.5B, Piper en_US-lessac-low):
  1. Continuous hands-free speaker stream (NO client JSON bargein control message):
     - Turn 1: probe_clip_24k.pcm [0.00s..2.15s] ("And so my fellow Americans.")
     - Natural mid-thought pause: 300 ms silence (long enough to trip Silero VAD
       stop_secs=0.2 -> VADUserStoppedSpeakingFrame -> FasterWhisperSTT emits Turn-1
       stt.final -> LocalLLM starts generating Turn-1 reply in the pre-TTS window).
     - Turn 2 resumption: synth_pause_clip_24k.pcm [0.32s..2.40s] ("What is the
       weather like in Lagos?") immediately after the pause + 1.0 s trailing silence,
       so Silero VAD fires VADUserStartedSpeakingFrame while LocalLLM is still
       generating Turn 1 (before PiperTTS emits any audio).
  2. Verify:
     - Turn-1 stt.final arrives.
     - LocalLLM cancels Turn-1 in-flight generation on VADUserStartedSpeakingFrame
       (llm.vad_cancelled >= 1), with zero explicit client JSON bargein and zero
       AcousticBargeIn InterruptionFrame needed.
     - Zero bytes of Turn-1 bot talk-over audio arrive on the WS wire
       (turn1_audio_bytes_on_wire == 0, turn1_tts_start_count == 0).
     - Turn 2 produces a clean stt.final transcript and outbound WS TTS audio with
       sub-1s stt_final -> first_ws_audio latency.

Runs two profiles:
  - wideband_16k_pre_tts_resumption: 16 kHz PCM16 wire, 0 ms RTT, 0% drop
  - phone_4g_8k_pre_tts_resumption: 8 kHz PCM16 wire, simulated 40 +/- 15 ms one-way jitter, 2% drop

Scope honesty: network RTT, jitter, and packet loss are deterministically simulated
client-side on loopback 127.0.0.1 WebSocket (not a real cellular WAN link).
"""

from __future__ import annotations

import asyncio
import json
import os
import random
import socket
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


def _load_slice_at_sr(path: Path, target_sr: int, start_secs: float, end_secs: float) -> bytes:
    raw = path.read_bytes()
    src_sr = 24000
    s0 = int(start_secs * src_sr)
    s1 = int(end_secs * src_sr)
    return resample_pcm16_mono(raw[s0 * 2 : s1 * 2], src_sr, target_sr)


def _silence(target_sr: int, secs: float) -> bytes:
    return np.zeros(int(round(secs * target_sr)), dtype=np.int16).tobytes()


def _find_processor(pipeline, cls_name: str):
    for proc in getattr(pipeline, "_processors", ()):
        if type(proc).__name__ == cls_name:
            return proc
    return None


async def run_pre_tts_resumption_profile(
    name: str,
    clip1_path: Path,
    clip2_path: Path,
    wire_sr: int,
    one_way_ms: float,
    jitter_ms: float,
    loss_pct: float,
    pause_ms: float = 300.0,
    seed: int = 188,
) -> dict:
    rng = random.Random(seed)
    # Turn 1 speech ends at ~2.15 s -> brief pause trips VAD stop_secs=0.2 ->
    # Turn 2 speech begins immediately (320 ms leading silence trimmed) while
    # LocalLLM is still generating Turn 1's reply pre-TTS.
    t1_pcm = _load_slice_at_sr(clip1_path, wire_sr, start_secs=0.0, end_secs=2.15)
    pause_pcm = _silence(wire_sr, pause_ms / 1000.0)
    t2_pcm = _load_slice_at_sr(clip2_path, wire_sr, start_secs=0.32, end_secs=2.40)
    tail_pcm = _silence(wire_sr, 1.0)
    full_pcm = t1_pcm + pause_pcm + t2_pcm + tail_pcm

    chunk_samples = int(wire_sr * 0.020)
    chunk_bytes = chunk_samples * 2
    port = _free_port()

    events: list[tuple[float, dict]] = []

    def _emit(ev: dict) -> None:
        events.append((time.perf_counter(), ev))

    transport, pipeline, worker = build_ws_worker(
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

    llm_proc = _find_processor(pipeline, "LocalLLM")
    tts_proc = _find_processor(pipeline, "PiperTTS")

    ready = asyncio.Event()

    @transport.event_handler("on_websocket_ready")
    async def _on_ready(_transport):
        ready.set()

    runner = WorkerRunner(handle_sigint=False)
    await runner.add_workers(worker)
    server_task = asyncio.create_task(runner.run())

    stream_done = asyncio.Event()

    t1_stt_final_t: float | None = None
    t2_stt_final_t: float | None = None
    t2_first_audio_t: float | None = None
    t2_last_audio_t: float | None = None

    t1_audio_bytes = 0
    t1_audio_frames = 0
    t1_tts_start_count = 0
    t2_audio_bytes = 0
    t2_audio_frames = 0
    t2_tts_start_count = 0
    interrupted_msgs = 0

    chunks_dropped = 0
    ws_json_msgs: list[tuple[float, dict]] = []
    stt_final_texts: list[str] = []

    try:
        await asyncio.wait_for(ready.wait(), timeout=10.0)
        async with websockets.connect(f"ws://127.0.0.1:{port}", max_size=None) as ws:
            async def _sender():
                nonlocal chunks_dropped
                t0 = time.perf_counter()
                for idx, off in enumerate(range(0, len(full_pcm), chunk_bytes)):
                    chunk = full_pcm[off : off + chunk_bytes]
                    target = t0 + idx * 0.020
                    if jitter_ms > 0:
                        target += rng.uniform(-jitter_ms, jitter_ms) / 1000.0
                    dt = target - time.perf_counter()
                    if dt > 0:
                        await asyncio.sleep(dt)
                    if loss_pct > 0.0 and rng.random() < (loss_pct / 100.0):
                        chunks_dropped += 1
                        continue
                    if one_way_ms > 0 and idx == 0:
                        await asyncio.sleep(one_way_ms / 1000.0)
                    await ws.send(chunk)
                stream_done.set()

            async def _receiver():
                nonlocal t1_stt_final_t, t2_stt_final_t
                nonlocal t2_first_audio_t, t2_last_audio_t
                nonlocal t1_audio_bytes, t1_audio_frames, t1_tts_start_count
                nonlocal t2_audio_bytes, t2_audio_frames, t2_tts_start_count
                nonlocal interrupted_msgs

                deadline = time.perf_counter() + 28.0
                while time.perf_counter() < deadline:
                    try:
                        raw = await asyncio.wait_for(ws.recv(), timeout=0.35)
                    except asyncio.TimeoutError:
                        if stream_done.is_set() and t2_first_audio_t is not None and t2_last_audio_t is not None:
                            if (time.perf_counter() - t2_last_audio_t) >= 0.8:
                                break
                        continue
                    except websockets.exceptions.ConnectionClosed:
                        break

                    now = time.perf_counter()
                    if isinstance(raw, str):
                        try:
                            msg = json.loads(raw)
                        except Exception:
                            continue
                        ws_json_msgs.append((now, msg))
                        mtype = msg.get("type")
                        if mtype == "stt.final":
                            text = str(msg.get("text", "")).strip()
                            stt_final_texts.append(text)
                            if len(stt_final_texts) == 1:
                                t1_stt_final_t = now
                            elif len(stt_final_texts) >= 2 and t2_stt_final_t is None:
                                t2_stt_final_t = now
                        elif mtype == "tts.start":
                            if t2_stt_final_t is None:
                                t1_tts_start_count += 1
                            else:
                                t2_tts_start_count += 1
                        elif mtype == "interrupted":
                            interrupted_msgs += 1
                    else:
                        if t2_stt_final_t is None:
                            t1_audio_bytes += len(raw)
                            t1_audio_frames += 1
                        else:
                            if t2_first_audio_t is None:
                                t2_first_audio_t = now
                            t2_last_audio_t = now
                            t2_audio_bytes += len(raw)
                            t2_audio_frames += 1

            await asyncio.gather(_sender(), _receiver())
    finally:
        await worker.queue_frame(EndFrame())
        try:
            await asyncio.wait_for(server_task, timeout=5.0)
        except Exception:
            server_task.cancel()

    t1_transcript = stt_final_texts[0] if len(stt_final_texts) >= 1 else ""
    t2_transcript = stt_final_texts[1] if len(stt_final_texts) >= 2 else ""

    t2_v2v_ms = (
        round((t2_first_audio_t - t2_stt_final_t) * 1000.0, 2)
        if (t2_stt_final_t is not None and t2_first_audio_t is not None)
        else None
    )
    t2_audio_ms = round((t2_audio_bytes / float(2 * wire_sr)) * 1000.0, 1)

    llm_vad_cancelled = int(getattr(llm_proc, "vad_cancelled", 0)) if llm_proc is not None else 0
    llm_cancelled = int(getattr(llm_proc, "cancelled", 0)) if llm_proc is not None else 0
    tts_dropped_replies = int(getattr(tts_proc, "dropped_replies", 0)) if tts_proc is not None else 0
    tts_vad_dropped = int(getattr(tts_proc, "vad_dropped", 0)) if tts_proc is not None else 0

    passed = (
        bool(t1_transcript)
        and bool(t2_transcript)
        and t1_audio_bytes == 0
        and t1_audio_frames == 0
        and t1_tts_start_count == 0
        and llm_vad_cancelled >= 1
        and t2_audio_bytes > 0
        and t2_v2v_ms is not None
        and t2_v2v_ms < 1000.0
    )

    return {
        "profile": name,
        "passed": passed,
        "resampler_backend": RESAMPLER_BACKEND,
        "network_sim": {
            "wire_sample_rate_hz": wire_sr,
            "one_way_ms": one_way_ms,
            "jitter_ms": jitter_ms,
            "loss_pct": loss_pct,
            "pause_ms": pause_ms,
            "chunks_dropped": chunks_dropped,
            "seed": seed,
        },
        "turn1": {
            "transcript": t1_transcript,
            "audio_bytes_on_wire": t1_audio_bytes,
            "audio_frames_on_wire": t1_audio_frames,
            "tts_start_count": t1_tts_start_count,
        },
        "pre_tts_resumption": {
            "explicit_bargein_sent": False,
            "llm_vad_cancelled": llm_vad_cancelled,
            "llm_cancelled": llm_cancelled,
            "tts_dropped_replies": tts_dropped_replies,
            "tts_vad_dropped": tts_vad_dropped,
            "interrupted_ws_msgs": interrupted_msgs,
        },
        "turn2": {
            "transcript": t2_transcript,
            "stt_final_to_first_ws_audio_ms": t2_v2v_ms,
            "audio_bytes": t2_audio_bytes,
            "audio_frames": t2_audio_frames,
            "audio_duration_ms": t2_audio_ms,
            "tts_start_count": t2_tts_start_count,
        },
        "stt_final_count": len(stt_final_texts),
        "fallbacks": dict(wl.FALLBACKS),
    }


def main() -> int:
    os.environ.setdefault("VS_WHISPER_LOOP_PROFILE", "fast")
    os.environ.setdefault("VS_VAD", "silero")
    os.environ.setdefault("VS_WHISPER_STT", "faster")
    os.environ.setdefault("VS_WHISPER_LLM", "llama")
    os.environ.setdefault("VS_WHISPER_TTS", "piper")

    preload = wl.preload_models(parallel=True)
    clip1 = ROOT / "fixtures" / "audio" / "probe_clip_24k.pcm"
    clip2 = ROOT / "fixtures" / "audio" / "synth_pause_clip_24k.pcm"

    async def _run_all():
        return {
            "wideband_16k_pre_tts_resumption": await run_pre_tts_resumption_profile(
                name="wideband_16k_pre_tts_resumption",
                clip1_path=clip1,
                clip2_path=clip2,
                wire_sr=16000,
                one_way_ms=0.0,
                jitter_ms=0.0,
                loss_pct=0.0,
                pause_ms=300.0,
                seed=188,
            ),
            "phone_4g_8k_pre_tts_resumption": await run_pre_tts_resumption_profile(
                name="phone_4g_8k_pre_tts_resumption",
                clip1_path=clip1,
                clip2_path=clip2,
                wire_sr=8000,
                one_way_ms=40.0,
                jitter_ms=15.0,
                loss_pct=2.0,
                pause_ms=300.0,
                seed=188,
            ),
        }

    results = asyncio.run(_run_all())
    all_passed = all(r["passed"] for r in results.values())
    out = {
        "probe": "pipecat_ws_pre_tts_resumption",
        "scope_honesty": (
            "Loopback 127.0.0.1 WebSocket with real local CPU models (Silero VAD, "
            "faster-whisper tiny.en, llama.cpp Qwen2.5-0.5B, Piper en_US-lessac-low); "
            "4G network RTT/jitter/loss simulated client-side."
        ),
        "all_passed": all_passed,
        "preload_ms": preload,
        "profiles": results,
    }
    out_path = ROOT / "probe-results" / "pipecat_ws_pre_tts_resumption_probe.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(out, indent=2) + "\n")
    print(json.dumps(out, indent=2))
    return 0 if all_passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
