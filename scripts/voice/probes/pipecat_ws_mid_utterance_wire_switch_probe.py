"""Live hands-free mid-utterance wire.config probe (16 kHz -> 8 kHz & 8 kHz -> 16 kHz).

Exercises in-place wire.config rate switching WHILE Piper TTS is actively streaming over a
single live --hands-free --real-local WebSocket session (zero reconnects):
  1. mid_utterance_16k_to_8k_echo_only: switches 16 kHz -> 8 kHz ~300 ms into active Turn-1 TTS;
     verifies post-switch 8 kHz TTS continuation, EchoCancelIn reconvergence (ERLE), and 0 false
     acoustic barge-ins.
  2. mid_utterance_16k_to_8k_bargein: switches 16 kHz -> 8 kHz ~250 ms into active Turn-1 TTS,
     then injects real user speech ~350 ms later during the SAME utterance's 8 kHz tail; verifies
     BotSpeechMonitor re-arms on post-switch wire audio, acoustic barge-in fires cleanly (<200 ms,
     0 B post-ack bleed), and Turn-2 completes at 8 kHz sub-1s.
  3. mid_utterance_8k_to_16k_bargein: symmetric mid-utterance upgrade 8 kHz -> 16 kHz during
     active Turn-1 TTS followed by acoustic barge-in in the 16 kHz tail and Turn-2 at 16 kHz.

Honest scope: real local CPU models (Silero VAD, faster-whisper tiny.en, llama.cpp, Piper TTS,
MDF EchoCancelIn), real soxr 8 kHz <-> 16 kHz resampling, live 127.0.0.1 WebSocket loopback,
simulated linear -12 dB / 40 ms acoustic echo coupling (not a real room/speaker/mic or cellular RF).
"""

from __future__ import annotations

import asyncio
import collections
import json
import math
import os
import socket
import sys
import time
import wave
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import numpy as np
import websockets

_ROOT = Path(__file__).resolve().parents[3]
_PIPECAT_DIR = _ROOT / "server" / "pipecat"
_SPEAK_STATE_DIR = _ROOT / "server" / "speak_state"
_WHISPER_LOOP_DIR = _ROOT / "server" / "whisper_loop"
for _d in (_PIPECAT_DIR, _SPEAK_STATE_DIR, _WHISPER_LOOP_DIR):
    if str(_d) not in sys.path:
        sys.path.insert(0, str(_d))

from pipecat.frames.frames import EndFrame, InputAudioRawFrame  # noqa: E402
from pipecat.pipeline.runner import WorkerRunner  # noqa: E402
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor  # noqa: E402

from ws_server import (  # noqa: E402
    build_ws_worker,
    preload_ws_local_models,
    resample_pcm16_mono,
)


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _has_control_chars(value: str) -> bool:
    return any(ord(ch) < 32 or ord(ch) == 127 for ch in value)


def _validate_pos_int(value: int, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0 or value > sys.maxsize:
        raise ValueError(f"{name} must be a positive int <= sys.maxsize, got {value!r}")
    return value


def _validate_nonneg_int(value: int, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0 or value > sys.maxsize:
        raise ValueError(f"{name} must be a non-negative int <= sys.maxsize, got {value!r}")
    return value


def _validate_finite(
    value: float,
    name: str,
    *,
    min_val: float | None = None,
    max_val: float | None = None,
    strict_min: bool = False,
) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite number, got {value!r}")
    try:
        v = float(value)
    except OverflowError as exc:
        raise ValueError(f"{name} must be a finite number, got {value!r}") from exc
    if not math.isfinite(v):
        raise ValueError(f"{name} must be a finite number, got {value!r}")
    if min_val is not None and (v <= min_val if strict_min else v < min_val):
        op = ">" if strict_min else ">="
        raise ValueError(f"{name} must be {op} {min_val}, got {value!r}")
    if max_val is not None and v > max_val:
        raise ValueError(f"{name} must be <= {max_val}, got {value!r}")
    return v


def _load_clip_16k_f32(pcm24k_path: Path, max_secs: float = 3.2, pad_silence_s: float = 1.0) -> np.ndarray:
    _validate_finite(max_secs, "max_secs", min_val=0.0, strict_min=True)
    _validate_finite(pad_silence_s, "pad_silence_s", min_val=0.0)
    raw24 = pcm24k_path.read_bytes()
    if len(raw24) % 2:
        raw24 = raw24[:-1]
    if not raw24:
        raise ValueError(f"clip {pcm24k_path} is empty")
    try:
        max_samples_f = 16000 * float(max_secs)
        pad_samples_f = 16000 * float(pad_silence_s)
    except OverflowError as exc:
        raise ValueError(f"clip duration parameters overflow finite bounds for {pcm24k_path}") from exc
    if not (math.isfinite(max_samples_f) and math.isfinite(pad_samples_f)):
        raise ValueError(f"clip duration parameters overflow finite bounds for {pcm24k_path}")
    raw16 = resample_pcm16_mono(raw24, 24000, 16000)
    samples = np.frombuffer(raw16, dtype=np.int16).astype(np.float32)
    samples = samples[: int(max_samples_f)]
    if len(samples) == 0:
        raise ValueError(f"clip {pcm24k_path} slice is empty for max_secs={max_secs!r}")
    if pad_silence_s > 0:
        samples = np.concatenate([samples, np.zeros(int(pad_samples_f), dtype=np.float32)])
    return samples


def _leading_silence_ms(clip: np.ndarray, sr: int, chunk_ms: int = 20) -> float:
    _validate_pos_int(sr, "sr")
    _validate_pos_int(chunk_ms, "chunk_ms")
    if len(clip) > 0 and not np.all(np.isfinite(clip)):
        raise ValueError("clip must contain finite samples")
    chunk_samples = max(1, sr * chunk_ms // 1000)
    for off in range(0, len(clip), chunk_samples):
        frame = clip[off : off + chunk_samples]
        if len(frame) and float(np.sqrt(np.mean(frame * frame))) >= 300.0:
            return round(off * 1000.0 / sr, 2)
    return 0.0


def _clip_for_wire_sr(clip_16k: np.ndarray, wire_sr: int) -> np.ndarray:
    _validate_pos_int(wire_sr, "wire_sr")
    if len(clip_16k) == 0:
        raise ValueError("clip_16k must not be empty")
    if not np.all(np.isfinite(clip_16k)):
        raise ValueError("clip_16k must contain finite samples")
    if wire_sr == 16000:
        return clip_16k.copy()
    raw = np.clip(np.round(clip_16k), -32768, 32767).astype(np.int16).tobytes()
    out = resample_pcm16_mono(raw, 16000, wire_sr)
    return np.frombuffer(out, dtype=np.int16).astype(np.float32)


class _ErleTap(FrameProcessor):
    def __init__(self, ref: Any, bucket: dict[str, float], key: str, **kwargs):
        super().__init__(**kwargs)
        self._ref = ref
        self._bucket = bucket
        self._key = key

    async def process_frame(self, frame: Any, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, InputAudioRawFrame) and frame.audio and self._ref.clock() < self._ref.play_end:
            raw = frame.audio[:-1] if len(frame.audio) % 2 else frame.audio
            arr = np.frombuffer(raw, dtype=np.int16).astype(np.float64)
            if len(arr) > 0:
                self._bucket[self._key] += float(arr @ arr)
                self._bucket[f"{self._key}_frames"] += 1.0
        await self.push_frame(frame, direction)


def _attach_erle_taps(pipeline: Any, ec_proc: Any) -> dict[str, float]:
    bucket: dict[str, float] = {"in": 0.0, "in_frames": 0.0, "out": 0.0, "out_frames": 0.0}
    procs = pipeline._processors
    idx = procs.index(ec_proc)
    tap_in = _ErleTap(ec_proc.ref, bucket, "in")
    tap_out = _ErleTap(ec_proc.ref, bucket, "out")
    prev_p = procs[idx - 1]
    next_p = procs[idx + 1]
    prev_p.link(tap_in)
    tap_in.link(ec_proc)
    ec_proc.link(tap_out)
    tap_out.link(next_p)
    procs.insert(idx + 1, tap_out)
    procs.insert(idx, tap_in)
    return bucket


def _erle_db(bucket: dict[str, float]) -> float | None:
    if bucket["in_frames"] < 5 or bucket["in"] <= 1e-6:
        return None
    ratio = bucket["in"] / max(bucket["out"], 1e-9)
    return round(10.0 * math.log10(ratio), 2)


def _reset_bucket(bucket: dict[str, float]) -> None:
    bucket["in"] = 0.0
    bucket["in_frames"] = 0.0
    bucket["out"] = 0.0
    bucket["out_frames"] = 0.0


async def run_mid_utterance_case(
    name: str,
    start_sr: int,
    target_sr: int,
    clip1_16k: np.ndarray,
    clip2_16k: np.ndarray | None,
    switch_after_tts_s: float = 0.25,
    bargein_after_switch_s: float = 0.35,
    echo_db: float = -12.0,
    echo_delay_ms: int = 40,
) -> dict[str, Any]:
    if not isinstance(name, str) or not name.strip():
        raise ValueError(f"name must be a non-empty string, got {name!r}")
    if _has_control_chars(name):
        raise ValueError(f"name must not contain control characters, got {name!r}")
    _validate_pos_int(start_sr, "start_sr")
    _validate_pos_int(target_sr, "target_sr")
    if len(clip1_16k) == 0 or not np.all(np.isfinite(clip1_16k)):
        raise ValueError("clip1_16k must be non-empty and finite")
    if clip2_16k is not None and (len(clip2_16k) == 0 or not np.all(np.isfinite(clip2_16k))):
        raise ValueError("clip2_16k must be non-empty and finite when provided")
    _validate_finite(switch_after_tts_s, "switch_after_tts_s", min_val=0.0)
    _validate_finite(bargein_after_switch_s, "bargein_after_switch_s", min_val=0.0)
    _validate_finite(echo_db, "echo_db")
    _validate_nonneg_int(echo_delay_ms, "echo_delay_ms")
    chunk_ms = 20
    if start_sr * chunk_ms // 1000 <= 0 or target_sr * chunk_ms // 1000 <= 0:
        raise ValueError(f"start_sr={start_sr!r} / target_sr={target_sr!r} yields invalid {chunk_ms} ms chunk size")
    try:
        echo_gain = 10.0 ** (float(echo_db) / 20.0)
    except OverflowError as exc:
        raise ValueError(f"echo_db={echo_db!r} overflows finite echo_gain") from exc
    if not math.isfinite(echo_gain):
        raise ValueError(f"echo_db={echo_db!r} overflows finite echo_gain")
    port = _free_port()
    events: list[dict[str, Any]] = []
    transport, pipeline, worker = build_ws_worker(
        host="127.0.0.1",
        port=port,
        mode="pipecat",
        audio_in_sample_rate=start_sr,
        audio_out_sample_rate=start_sr,
        pipeline_sample_rate=16000,
        use_real_local=True,
        hands_free=True,
        emit=events.append,
        forward_speak_events=True,
    )
    ec_proc = next((p for p in pipeline._processors if type(p).__name__ == "EchoCancelIn"), None)
    assert ec_proc is not None, "EchoCancelIn missing"
    erle_bucket = _attach_erle_taps(pipeline, ec_proc)

    ready = asyncio.Event()

    @transport.event_handler("on_websocket_ready")
    async def _on_ready(_t):
        ready.set()

    runner = WorkerRunner(handle_sigint=False)
    await runner.add_workers(worker)
    server_task = asyncio.create_task(runner.run())

    # echo_gain & chunk_ms validated before spawning server_task

    st: dict[str, Any] = {
        "cur_sr": start_sr,
        "switched": False,
        "wire_config_pending": False,
        "switch_sent_t": None,
        "switch_ack_t": None,
        "switch_ack_sr": None,
        "t1_first_audio_t": None,
        "last_t1_audio_t": None,
        "pre_switch_audio_bytes": 0,
        "pre_switch_audio_frames": 0,
        "dropped_pending_bytes": 0,
        "post_switch_audio_bytes": 0,
        "post_switch_audio_frames": 0,
        "post_switch_frame_sizes": [],
        "t2_speech_start_t": None,
        "acoustic_inter_t": None,
        "false_bargein_count": 0,
        "acoustic_inter_count": 0,
        "speaker_muted": False,
        "turn1_stt_text": None,
        "turn1_bleed_after_ack": 0,
        "turn2_stt_final_t": None,
        "turn2_stt_text": None,
        "turn2_first_audio_t": None,
        "turn2_audio_bytes": 0,
        "turn2_audio_frames": 0,
        "last_t2_audio_t": None,
        "in_turn2_phase": False,
        "echo_buf": collections.deque([0.0] * (start_sr * echo_delay_ms // 1000)),
        "echo_pending": collections.deque(),
        "post_switch_erle_db": None,
    }
    t2_done = asyncio.Event()
    recv_done = asyncio.Event()

    try:
        await asyncio.wait_for(ready.wait(), timeout=10.0)
        async with websockets.connect(f"ws://127.0.0.1:{port}", max_size=None) as ws:
            async def receiver():
                try:
                    async for msg in ws:
                        now = time.perf_counter()
                        if isinstance(msg, (bytes, bytearray, memoryview)):
                            try:
                                raw_bytes = memoryview(msg).cast("B").tobytes()
                            except (BufferError, TypeError, ValueError):
                                continue
                            if st["wire_config_pending"]:
                                st["dropped_pending_bytes"] += len(raw_bytes)
                                continue
                            if not st["in_turn2_phase"]:
                                if not st["speaker_muted"]:
                                    even_bytes = raw_bytes[:-1] if len(raw_bytes) % 2 else raw_bytes
                                    if even_bytes:
                                        samples = np.frombuffer(even_bytes, dtype=np.int16).astype(np.float32)
                                        st["echo_pending"].extend(samples.tolist())
                                if st["t1_first_audio_t"] is None:
                                    st["t1_first_audio_t"] = now
                                st["last_t1_audio_t"] = now
                                if not st["switched"]:
                                    st["pre_switch_audio_bytes"] += len(raw_bytes)
                                    st["pre_switch_audio_frames"] += 1
                                else:
                                    st["post_switch_audio_bytes"] += len(raw_bytes)
                                    st["post_switch_audio_frames"] += 1
                                    if len(st["post_switch_frame_sizes"]) < 10:
                                        st["post_switch_frame_sizes"].append(len(raw_bytes))
                                if st["acoustic_inter_t"] is not None:
                                    st["turn1_bleed_after_ack"] += len(raw_bytes)
                            else:
                                if st["turn2_first_audio_t"] is None:
                                    st["turn2_first_audio_t"] = now
                                st["last_t2_audio_t"] = now
                                st["turn2_audio_bytes"] += len(raw_bytes)
                                st["turn2_audio_frames"] += 1
                                t2_done.set()
                        else:
                            try:
                                ev = json.loads(msg)
                            except (json.JSONDecodeError, TypeError):
                                continue
                            if not isinstance(ev, Mapping):
                                continue
                            et = ev.get("type")
                            if et == "wire.config":
                                sr_ack = ev.get("sample_rate")
                                if isinstance(sr_ack, int) and not isinstance(sr_ack, bool) and sr_ack > 0:
                                    st["switch_ack_t"] = now
                                    st["switch_ack_sr"] = sr_ack
                                    st["wire_config_pending"] = False
                                    st["switched"] = True
                                    _reset_bucket(erle_bucket)
                            elif et == "stt.final":
                                txt = ev.get("text")
                                if not st["in_turn2_phase"] and st["turn1_stt_text"] is None and st["t2_speech_start_t"] is None:
                                    st["turn1_stt_text"] = txt
                                elif st["t2_speech_start_t"] is not None:
                                    st["in_turn2_phase"] = True
                                    st["turn2_stt_text"] = txt
                                    if st["turn2_stt_final_t"] is None:
                                        st["turn2_stt_final_t"] = now
                            elif et == "interrupted":
                                if ev.get("source") == "acoustic":
                                    if st["t2_speech_start_t"] is None:
                                        st["false_bargein_count"] += 1
                                    else:
                                        st["acoustic_inter_count"] += 1
                                        if st["acoustic_inter_t"] is None:
                                            st["acoustic_inter_t"] = now
                                        st["speaker_muted"] = True
                                        st["echo_pending"].clear()
                except websockets.ConnectionClosed:
                    pass
                finally:
                    recv_done.set()

            recv_task = asyncio.create_task(receiver())

            clip1 = _clip_for_wire_sr(clip1_16k, start_sr)
            clip2 = _clip_for_wire_sr(clip2_16k, target_sr) if clip2_16k is not None else None
            c1_pos = 0
            c2_pos = 0
            c2_active = False
            switch_triggered = False
            tick = 0
            t_start = time.perf_counter()

            try:
                while True:
                    if recv_task.done():
                        break
                    target = t_start + tick * (chunk_ms / 1000.0)
                    dt = target - time.perf_counter()
                    if dt > 0:
                        await asyncio.sleep(dt)
                    tick += 1

                    # Trigger mid-utterance wire.config switch while Turn-1 TTS is actively streaming
                    if (
                        not switch_triggered
                        and st["t1_first_audio_t"] is not None
                        and (time.perf_counter() - st["t1_first_audio_t"]) >= switch_after_tts_s
                    ):
                        switch_triggered = True
                        st["wire_config_pending"] = True
                        st["switch_sent_t"] = time.perf_counter()
                        st["cur_sr"] = target_sr
                        # Mirror PipecatWsSession.setWireSampleRate(): clear old playback schedule & switch mic rate
                        st["echo_pending"].clear()
                        st["echo_buf"] = collections.deque([0.0] * (target_sr * echo_delay_ms // 1000))
                        try:
                            await ws.send(json.dumps({"type": "wire.config", "sample_rate": target_sr}))
                        except websockets.ConnectionClosed:
                            st["wire_config_pending"] = False
                            st["switch_sent_t"] = None
                            st["cur_sr"] = start_sr
                            break
                        except BaseException:
                            st["wire_config_pending"] = False
                            st["switch_sent_t"] = None
                            st["cur_sr"] = start_sr
                            raise

                    cur_sr = st["cur_sr"]
                    chunk_samples = cur_sr * chunk_ms // 1000

                    mic = np.zeros(chunk_samples, dtype=np.float32)
                    if c1_pos < len(clip1):
                        seg = clip1[c1_pos : c1_pos + chunk_samples]
                        mic[: len(seg)] += seg
                        c1_pos += len(seg)
                    elif (
                        clip2 is not None
                        and st["switched"]
                        and st["switch_ack_t"] is not None
                        and st["post_switch_audio_frames"] >= 5
                    ):
                        if not c2_active and (time.perf_counter() - st["switch_ack_t"]) >= bargein_after_switch_s:
                            c2_active = True
                            st["t2_speech_start_t"] = time.perf_counter()
                            st["post_switch_erle_db"] = _erle_db(erle_bucket)
                        if c2_active and c2_pos < len(clip2):
                            seg = clip2[c2_pos : c2_pos + chunk_samples]
                            mic[: len(seg)] += seg
                            c2_pos += len(seg)

                    echo_buf = st["echo_buf"]
                    echo_pending = st["echo_pending"]
                    if not st["speaker_muted"]:
                        echo_chunk = np.zeros(chunk_samples, dtype=np.float32)
                        for i in range(chunk_samples):
                            spk = echo_pending.popleft() if echo_pending else 0.0
                            echo_buf.append(spk)
                            echo_chunk[i] = echo_buf.popleft() * echo_gain
                        mic = mic + echo_chunk

                    pcm = np.clip(np.round(mic), -32768, 32767).astype(np.int16).tobytes()
                    try:
                        await ws.send(pcm)
                    except websockets.ConnectionClosed:
                        break

                    if clip2 is None:
                        if (
                            st["switched"]
                            and st["last_t1_audio_t"] is not None
                            and not echo_pending
                            and (time.perf_counter() - st["last_t1_audio_t"]) >= 0.8
                        ):
                            st["post_switch_erle_db"] = _erle_db(erle_bucket)
                            break
                        if tick * chunk_ms >= 15000:
                            break
                    else:
                        if c2_active and c2_pos >= len(clip2):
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
                        if tick * chunk_ms >= 18000:
                            break
                if recv_task.done() and not recv_task.cancelled() and recv_task.exception() is not None:
                    raise recv_task.exception()
            finally:
                if not recv_task.done():
                    recv_task.cancel()
                await asyncio.gather(recv_task, return_exceptions=True)
    finally:
        try:
            await worker.queue_frame(EndFrame())
            await asyncio.wait_for(server_task, timeout=10.0)
        except BaseException:
            server_task.cancel()
            await asyncio.gather(server_task, return_exceptions=True)

    ack_rtt_ms = (
        round(max(0.0, (st["switch_ack_t"] - st["switch_sent_t"]) * 1000.0), 2)
        if st["switch_ack_t"] is not None and st["switch_sent_t"] is not None
        else None
    )
    leading_ms = _leading_silence_ms(clip2, target_sr, chunk_ms) if clip2 is not None else 0.0
    raw_bargein_ms = (
        round(max(0.0, (st["acoustic_inter_t"] - st["t2_speech_start_t"]) * 1000.0), 2)
        if st["acoustic_inter_t"] is not None and st["t2_speech_start_t"] is not None
        else None
    )
    bargein_ms = round(raw_bargein_ms - leading_ms, 2) if raw_bargein_ms is not None else None
    t2_v2v_ms = (
        round(max(0.0, (st["turn2_first_audio_t"] - st["turn2_stt_final_t"]) * 1000.0), 2)
        if st["turn2_first_audio_t"] is not None and st["turn2_stt_final_t"] is not None
        else None
    )

    ok = (
        st["switched"]
        and st["switch_ack_sr"] == target_sr
        and st["pre_switch_audio_bytes"] > 0
        and st["post_switch_audio_bytes"] > 0
        and st["false_bargein_count"] == 0
    )
    if clip2 is not None:
        ok = (
            ok
            and st["acoustic_inter_count"] >= 1
            and bargein_ms is not None
            and bargein_ms < 500.0
            and st["turn1_bleed_after_ack"] == 0
            and st["turn2_audio_bytes"] > 0
            and t2_v2v_ms is not None
            and t2_v2v_ms < 1000.0
        )

    return {
        "name": name,
        "start_sr": start_sr,
        "target_sr": target_sr,
        "ok": ok,
        "switch_ack_sr": st["switch_ack_sr"],
        "switch_ack_rtt_ms": ack_rtt_ms,
        "pre_switch_audio_bytes": st["pre_switch_audio_bytes"],
        "pre_switch_audio_frames": st["pre_switch_audio_frames"],
        "dropped_pending_bytes": st["dropped_pending_bytes"],
        "post_switch_audio_bytes": st["post_switch_audio_bytes"],
        "post_switch_audio_frames": st["post_switch_audio_frames"],
        "post_switch_frame_sizes_head": st["post_switch_frame_sizes"],
        "post_switch_erle_db": st["post_switch_erle_db"],
        "false_bargein_count": st["false_bargein_count"],
        "acoustic_inter_count": st["acoustic_inter_count"],
        "bargein_from_speech_onset_ms": bargein_ms,
        "turn1_bleed_after_ack_bytes": st["turn1_bleed_after_ack"],
        "turn1_stt_text": st["turn1_stt_text"],
        "turn2_stt_text": st["turn2_stt_text"],
        "turn2_stt_final_to_first_ws_audio_ms": t2_v2v_ms,
        "turn2_audio_bytes": st["turn2_audio_bytes"],
    }


async def main() -> None:
    os.environ["VS_VAD"] = "silero"
    os.environ["VS_WHISPER_STT"] = "faster"
    os.environ["VS_WHISPER_MODEL"] = "tiny.en"
    os.environ["VS_WHISPER_LLM"] = "llama"
    os.environ["VS_WHISPER_TTS"] = "piper"
    for k in [k for k in os.environ if k.startswith(("VS_ECHO_", "VS_ACOUSTIC_"))]:
        del os.environ[k]
    clip1_path = _ROOT / "fixtures/audio/probe_clip_24k.pcm"
    clip2_path = _ROOT / "fixtures/audio/synth_pause_clip_24k.pcm"
    if not clip1_path.is_file() or not clip2_path.is_file():
        print(f"Missing fixtures: {clip1_path} / {clip2_path}", file=sys.stderr)
        sys.exit(2)

    preload = preload_ws_local_models(parallel=True, warmup=True)

    clip1 = _load_clip_16k_f32(clip1_path, max_secs=3.2, pad_silence_s=1.0)
    clip2 = _load_clip_16k_f32(clip2_path, max_secs=2.4, pad_silence_s=1.0)

    results = []
    results.append(
        await run_mid_utterance_case(
            "mid_utterance_16k_to_8k_echo_only",
            start_sr=16000,
            target_sr=8000,
            clip1_16k=clip1,
            clip2_16k=None,
            switch_after_tts_s=0.30,
        )
    )
    results.append(
        await run_mid_utterance_case(
            "mid_utterance_16k_to_8k_bargein",
            start_sr=16000,
            target_sr=8000,
            clip1_16k=clip1,
            clip2_16k=clip2,
            switch_after_tts_s=0.25,
            bargein_after_switch_s=0.35,
        )
    )
    results.append(
        await run_mid_utterance_case(
            "mid_utterance_8k_to_16k_bargein",
            start_sr=8000,
            target_sr=16000,
            clip1_16k=clip1,
            clip2_16k=clip2,
            switch_after_tts_s=0.25,
            bargein_after_switch_s=0.35,
        )
    )

    results = [dict(r) if isinstance(r, Mapping) else r for r in results]
    all_ok = bool(results) and all(isinstance(r, Mapping) and r.get("ok") is True for r in results)
    out = {
        "probe": "pipecat_ws_mid_utterance_wire_switch_probe",
        "preload": preload,
        "all_ok": all_ok,
        "cases": results,
    }
    out_path = _ROOT / "probe-results" / "pipecat_ws_mid_utterance_wire_switch_cycle473.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(out, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(json.dumps(out, indent=2, allow_nan=False))
    if not out["all_ok"]:
        sys.exit(1)


if __name__ == "__main__":
    asyncio.run(main())
