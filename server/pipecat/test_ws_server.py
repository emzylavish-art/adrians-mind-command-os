"""Tests for server/pipecat/ws_server.py: serializer, dry-construct, and live loopback WS."""

from __future__ import annotations

import asyncio
import json
import socket
import sys
from pathlib import Path

import websockets

_HERE = Path(__file__).resolve().parent
for p in (_HERE, _HERE.parent / "speak_state"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from pipecat.frames.frames import (  # noqa: E402
    EndFrame,
    InputAudioRawFrame,
    InterruptionFrame,
    OutputAudioRawFrame,
    OutputTransportMessageUrgentFrame,
    TTSAudioRawFrame,
    TranscriptionFrame,
)
from pipecat.pipeline.runner import WorkerRunner  # noqa: E402

from ws_server import (  # noqa: E402
    RawPcmSpeakSerializer,
    build_ws_worker,
    dry_construct,
)


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def test_serializer_roundtrip():
    ser = RawPcmSpeakSerializer(input_sample_rate=16000)

    async def _run():
        pcm = b"\x01\x02" * 160
        f_in = await ser.deserialize(pcm)
        assert isinstance(f_in, InputAudioRawFrame)
        assert f_in.audio == pcm and f_in.sample_rate == 16000 and f_in.num_channels == 1

        assert await ser.deserialize(b"") is None
        assert isinstance(await ser.deserialize(json.dumps({"type": "bargein"})), InterruptionFrame)
        assert isinstance(await ser.deserialize(json.dumps({"type": "interrupt"})), InterruptionFrame)

        f_txt = await ser.deserialize(json.dumps({"type": "text", "text": "hello world"}))
        assert isinstance(f_txt, TranscriptionFrame) and f_txt.text == "hello world"
        assert await ser.deserialize("not-json") is None

        tts = TTSAudioRawFrame(audio=pcm, sample_rate=16000, num_channels=1)
        assert await ser.serialize(tts) == pcm
        assert await ser.serialize(OutputAudioRawFrame(audio=pcm, sample_rate=16000, num_channels=1)) == pcm

        inter = await ser.serialize(InterruptionFrame())
        assert json.loads(inter) == {"type": "interrupted"}

        msg = await ser.serialize(OutputTransportMessageUrgentFrame(message={"type": "stt.final", "text": "hi"}))
        assert json.loads(msg) == {"type": "stt.final", "text": "hi"}

    asyncio.run(_run())


def test_dry_construct_ws():
    res = dry_construct(mode="pipecat", use_real_local=False)
    assert res["ok"] is True
    assert res["mode"] == "pipecat"
    assert res["transport"] == "SingleClientWebsocketServerTransport"
    assert res["serializer"] == "RawPcmSpeakSerializer"
    assert "SpeakStateBridge" in res["processor_types"]


def test_live_loopback_ws_text_and_bargein():
    port = _free_port()
    observed_events: list[dict] = []

    async def _run():
        transport, _pipeline, worker = build_ws_worker(
            host="127.0.0.1",
            port=port,
            mode="pipecat",
            use_real_local=False,
            emit=observed_events.append,
            forward_speak_events=True,
        )
        ready = asyncio.Event()

        @transport.event_handler("on_websocket_ready")
        async def _on_ready(_transport):
            ready.set()

        runner = WorkerRunner(handle_sigint=False)
        await runner.add_workers(worker)
        server_task = asyncio.create_task(runner.run())
        received_json: list[dict] = []

        try:
            await asyncio.wait_for(ready.wait(), timeout=5.0)
            async with websockets.connect(f"ws://127.0.0.1:{port}") as ws:
                await ws.send(json.dumps({"type": "text", "text": "check status"}))
                await asyncio.sleep(0.15)
                await ws.send(json.dumps({"type": "bargein"}))

                deadline = asyncio.get_running_loop().time() + 2.0
                while asyncio.get_running_loop().time() < deadline:
                    try:
                        raw = await asyncio.wait_for(ws.recv(), timeout=0.25)
                    except asyncio.TimeoutError:
                        if any(m.get("type") == "interrupted" for m in received_json):
                            break
                        continue
                    if isinstance(raw, str):
                        received_json.append(json.loads(raw))
                    if any(m.get("type") == "interrupted" for m in received_json):
                        break
        finally:
            await worker.queue_frame(EndFrame())
            await asyncio.wait_for(server_task, timeout=5.0)

        return received_json

    msgs = asyncio.run(_run())
    ev_types = [e["type"] for e in observed_events]
    assert "pipeline.mode" in ev_types
    assert "stt.final" in ev_types
    assert any(m.get("type") == "interrupted" for m in msgs)

def test_serializer_narrowband_8k_resample():
    import numpy as np

    ser = RawPcmSpeakSerializer(
        input_sample_rate=8000,
        pipeline_sample_rate=16000,
        output_sample_rate=8000,
    )

    async def _run():
        # 20 ms at 8 kHz = 160 samples (320 bytes)
        t8 = np.arange(160, dtype=np.float32) / 8000.0
        pcm8 = (np.sin(2 * np.pi * 440.0 * t8) * 12000).astype(np.int16).tobytes()
        f_in = await ser.deserialize(pcm8)
        assert isinstance(f_in, InputAudioRawFrame)
        assert f_in.sample_rate == 16000
        assert len(f_in.audio) == 640  # 320 samples at 16 kHz

        # Outbound 16 kHz (320 samples, 640 bytes) -> 8 kHz (160 samples, 320 bytes)
        tts16 = TTSAudioRawFrame(audio=f_in.audio, sample_rate=16000, num_channels=1)
        wire_out = await ser.serialize(tts16)
        assert isinstance(wire_out, bytes)
        assert len(wire_out) == 320

    asyncio.run(_run())

def test_resample_antialiasing_and_bargein_id():
    import numpy as np
    from ws_server import RESAMPLER_BACKEND, resample_pcm16_mono

    assert RESAMPLER_BACKEND == "soxr"

    # 5 kHz out-of-band tone at 24 kHz downsampled to 8 kHz (Nyquist = 4 kHz)
    t24 = np.arange(24000, dtype=np.float32) / 24000.0
    oob = (np.sin(2 * np.pi * 5000.0 * t24) * 10000).astype(np.int16).tobytes()
    down = resample_pcm16_mono(oob, 24000, 8000)
    down_i16 = np.frombuffer(down, dtype=np.int16).astype(np.float64)
    in_rms = float(np.sqrt(np.mean((np.frombuffer(oob, dtype=np.int16).astype(np.float64)) ** 2)))
    out_rms = float(np.sqrt(np.mean(down_i16 ** 2)))
    # Expect > 35 dB rejection (~56x lower RMS) vs linear (~1.15x)
    assert out_rms < in_rms / 50.0, f"expected >34 dB OOB rejection, got in={in_rms:.1f} out={out_rms:.1f}"

    # Barge-in id correlation roundtrip
    ser = RawPcmSpeakSerializer(input_sample_rate=16000)

    async def _run():
        f1 = await ser.deserialize(json.dumps({"type": "bargein", "id": "b-143"}))
        assert isinstance(f1, InterruptionFrame)
        out1 = json.loads(await ser.serialize(InterruptionFrame()))
        assert out1 == {"type": "interrupted", "id": "b-143"}

        # Backwards-compatible no-id barge-in
        f2 = await ser.deserialize(json.dumps({"type": "bargein"}))
        assert isinstance(f2, InterruptionFrame)
        out2 = json.loads(await ser.serialize(InterruptionFrame()))
        assert out2 == {"type": "interrupted"}

    asyncio.run(_run())

def test_ws_multiturn_bargein_and_turn2_recovery():
    """Verify Turn 1 -> bargein(id) -> interrupted(id) -> immediate Turn 2 over same WS."""
    import socket
    import time
    import websockets
    from pipecat.frames.frames import EndFrame
    from pipecat.pipeline.runner import WorkerRunner
    from ws_server import build_ws_worker

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        port = int(s.getsockname()[1])

    observed_events = []

    async def _run():
        transport, _pipeline, worker = build_ws_worker(
            host="127.0.0.1",
            port=port,
            mode="pipecat",
            use_real_local=False,
            emit=observed_events.append,
            forward_speak_events=True,
        )
        ready = asyncio.Event()

        @transport.event_handler("on_websocket_ready")
        async def _on_ready(_t):
            ready.set()

        runner = WorkerRunner(handle_sigint=False)
        await runner.add_workers(worker)
        server_task = asyncio.create_task(runner.run())
        received_json = []
        try:
            await asyncio.wait_for(ready.wait(), timeout=5.0)
            async with websockets.connect(f"ws://127.0.0.1:{port}") as ws:
                # Turn 1
                await ws.send(json.dumps({"type": "text", "text": "turn one hello"}))
                # Barge-in with correlation id
                await ws.send(json.dumps({"type": "bargein", "id": "bi-turn1"}))
                deadline = asyncio.get_event_loop().time() + 5.0
                got_ack = False
                while asyncio.get_event_loop().time() < deadline:
                    raw = await asyncio.wait_for(ws.recv(), timeout=2.0)
                    if isinstance(raw, str):
                        msg = json.loads(raw)
                        received_json.append(msg)
                        if msg.get("type") == "interrupted" and msg.get("id") == "bi-turn1":
                            got_ack = True
                            break
                assert got_ack, f"missing interrupted ack with id bi-turn1: {received_json}"

                # Immediate Turn 2 on same WS connection
                await ws.send(json.dumps({"type": "text", "text": "turn two lagos weather"}))
                got_t2 = False
                deadline2 = asyncio.get_event_loop().time() + 5.0
                while asyncio.get_event_loop().time() < deadline2:
                    raw = await asyncio.wait_for(ws.recv(), timeout=2.0)
                    if isinstance(raw, str):
                        msg = json.loads(raw)
                        received_json.append(msg)
                        if msg.get("type") == "stt.final" and "lagos" in str(msg.get("text", "")).lower():
                            got_t2 = True
                            break
                assert got_t2, f"missing Turn 2 stt.final over WS: {received_json}"
        finally:
            await worker.queue_frame(EndFrame())
            await asyncio.wait_for(server_task, timeout=5.0)
        return received_json

    msgs = asyncio.run(_run())
    stt_finals = [e for e in observed_events if e.get("type") == "stt.final"]
    assert len(stt_finals) >= 2, f"expected >=2 stt.final events, got {stt_finals}"
    assert "turn one" in stt_finals[0].get("text", "").lower()
    assert "lagos" in stt_finals[-1].get("text", "").lower()
    assert any(m.get("type") == "interrupted" and m.get("id") == "bi-turn1" for m in msgs)


def test_acoustic_bargein_processor_and_serializer():
    """Verify AcousticBargeIn fires InterruptionFrame(source='acoustic') only while bot speaks."""
    from pipecat.frames.frames import (
        TTSStartedFrame,
        TTSStoppedFrame,
        VADUserStartedSpeakingFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection
    from ws_server import AcousticBargeIn, BotSpeechMonitor, BotSpeechTap, RawPcmSpeakSerializer

    monitor = BotSpeechMonitor()
    bargein = AcousticBargeIn(monitor)
    tap = BotSpeechTap(monitor)
    emitted = []

    async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
        emitted.append(frame)

    bargein.push_frame = _capture  # type: ignore[method-assign]
    tap.push_frame = lambda f, d=FrameDirection.DOWNSTREAM: asyncio.sleep(0)  # type: ignore[method-assign]

    async def _run():
        # Idle: VADUserStartedSpeakingFrame must NOT emit InterruptionFrame
        await bargein.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
        assert bargein.bargeins == 0
        assert not any(isinstance(f, InterruptionFrame) for f in emitted)

        # Bot starts speaking -> VADUserStartedSpeakingFrame MUST emit acoustic InterruptionFrame
        await tap.process_frame(TTSStartedFrame(), FrameDirection.DOWNSTREAM)
        assert monitor.speaking is True
        emitted.clear()
        await bargein.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
        assert bargein.bargeins == 1
        assert monitor.speaking is False
        inters = [f for f in emitted if isinstance(f, InterruptionFrame)]
        assert len(inters) == 1
        assert inters[0].metadata.get("source") == "acoustic"

        # Serializer emits source='acoustic' without consuming pending explicit bargein ids
        ser = RawPcmSpeakSerializer(input_sample_rate=16000)
        await ser.deserialize(json.dumps({"type": "bargein", "id": "explicit-1"}))
        out_ac = json.loads(await ser.serialize(inters[0]))
        assert out_ac == {"type": "interrupted", "source": "acoustic"}
        out_ex = json.loads(await ser.serialize(InterruptionFrame()))
        assert out_ex == {"type": "interrupted", "id": "explicit-1"}

        # Wire-paced on_audio_out and on_interruption hooks (used by EchoCancelIn PlaybackRef)
        from pipecat.frames.frames import OutputAudioRawFrame
        seen_audio = []
        seen_cuts = []
        ser.on_audio_out = lambda raw, sr: seen_audio.append((len(raw), sr))
        ser.on_interruption = lambda: seen_cuts.append(True)
        await ser.serialize(OutputAudioRawFrame(audio=b"\x01\x02" * 160, sample_rate=16000, num_channels=1))
        await ser.serialize(InterruptionFrame())
        assert seen_audio == [(320, 16000)]
        assert seen_cuts == [True]

        # Bot stops speaking with no queued audio -> idle again
        await tap.process_frame(TTSStartedFrame(), FrameDirection.DOWNSTREAM)
        assert monitor.speaking is True
        await tap.process_frame(TTSStoppedFrame(), FrameDirection.DOWNSTREAM)
        assert monitor.speaking is False

        # Faster-than-realtime TTS: TTSStoppedFrame arrives early while 1.0s of audio
        # is still paced on transport.output() -> monitor.speaking stays True until window ends
        from pipecat.frames.frames import TTSAudioRawFrame
        now = [100.0]
        m2 = BotSpeechMonitor(clock=lambda: now[0])
        m2.on_frame(TTSStartedFrame())
        m2.on_frame(TTSAudioRawFrame(audio=b"\x00" * 32000, sample_rate=16000, num_channels=1))
        m2.on_frame(TTSStoppedFrame())
        now[0] = 100.4
        assert m2.speaking is True
        now[0] = 101.1
        assert m2.speaking is False

    asyncio.run(_run())


def test_narrowband_bandlimited_playback_ref_hook():
    """Verify 8 kHz wire mode feeds bandlimited (<4 kHz) PlaybackRef to on_audio_out."""
    import math
    import numpy as np
    from pipecat.frames.frames import OutputAudioRawFrame
    from ws_server import RawPcmSpeakSerializer

    sr = 16000
    n = 1600  # 100 ms
    t = np.arange(n, dtype=np.float64) / sr
    # 1 kHz in-band tone + 6 kHz out-of-band tone (above 8 kHz Nyquist of 4 kHz)
    sig_1k = np.sin(2.0 * math.pi * 1000.0 * t)
    sig_6k = np.sin(2.0 * math.pi * 6000.0 * t)
    pcm = np.clip(np.rint(10000.0 * (sig_1k + sig_6k)), -32768, 32767).astype(np.int16).tobytes()

    ser_nb = RawPcmSpeakSerializer(input_sample_rate=8000, pipeline_sample_rate=16000, output_sample_rate=8000)
    captured = []
    ser_nb.on_audio_out = lambda raw, srate: captured.append((raw, srate))

    wire = asyncio.run(ser_nb.serialize(OutputAudioRawFrame(audio=pcm, sample_rate=16000, num_channels=1)))
    assert isinstance(wire, bytes) and len(wire) == len(pcm) // 2
    assert len(captured) == 1
    ref_raw, ref_sr = captured[0]
    assert ref_sr == 16000
    assert len(ref_raw) == len(pcm)

    ref_f = np.frombuffer(ref_raw, dtype=np.int16).astype(np.float64)
    in_f = np.frombuffer(pcm, dtype=np.int16).astype(np.float64)
    spec_ref = np.abs(np.fft.rfft(ref_f))
    spec_in = np.abs(np.fft.rfft(in_f))
    freqs = np.fft.rfftfreq(len(ref_f), 1.0 / sr)
    idx_1k = int(np.argmin(np.abs(freqs - 1000.0)))
    idx_6k = int(np.argmin(np.abs(freqs - 6000.0)))
    # In-band 1 kHz preserved within 1 dB; out-of-band 6 kHz attenuated >30 dB
    ratio_1k_db = 20.0 * math.log10((spec_ref[idx_1k] + 1e-9) / (spec_in[idx_1k] + 1e-9))
    ratio_6k_db = 20.0 * math.log10((spec_ref[idx_6k] + 1e-9) / (spec_in[idx_6k] + 1e-9))
    assert abs(ratio_1k_db) < 1.0, f"1 kHz altered too much: {ratio_1k_db:.2f} dB"
    assert ratio_6k_db < -30.0, f"6 kHz not attenuated enough in PlaybackRef: {ratio_6k_db:.2f} dB"


def test_hands_free_echo_defaults_preset():
    """Verify HANDS_FREE_ECHO_DEFAULTS populates missing VS_ECHO_* keys without overriding caller settings."""
    from ws_server import HANDS_FREE_ECHO_DEFAULTS, apply_hands_free_echo_defaults

    env: dict[str, str] = {"VS_ECHO_LEVEL_MAX_RATIO": "0.65"}
    applied = apply_hands_free_echo_defaults(env)
    assert env["VS_ECHO_LEVEL_MAX_RATIO"] == "0.65"
    assert "VS_ECHO_LEVEL_MAX_RATIO" not in applied
    for k, v in HANDS_FREE_ECHO_DEFAULTS.items():
        if k != "VS_ECHO_LEVEL_MAX_RATIO":
            assert env[k] == v
            assert applied[k] == v
    assert env["VS_ECHO_GUARD"] == "mdf"
    assert env["VS_ECHO_LEVEL_SOFT_KNEE"] == "1"
    assert env["VS_ECHO_FG_RESET_DT_GUARD"] == "1"


def test_hands_free_maxlag_wired_to_echo_cancel(monkeypatch):
    """Verify VS_ECHO_MAXLAG_MS=360 is in HANDS_FREE_ECHO_DEFAULTS and wired to EchoCancelIn.L."""
    import sys
    from pathlib import Path
    from ws_server import HANDS_FREE_ECHO_DEFAULTS

    assert HANDS_FREE_ECHO_DEFAULTS["VS_ECHO_MAXLAG_MS"] == "360"
    assert HANDS_FREE_ECHO_DEFAULTS["VS_ECHO_LEVEL_CUT_RELEASE"] == "1"
    wl_dir = str(Path(__file__).resolve().parents[1] / "whisper_loop")
    if wl_dir not in sys.path:
        sys.path.insert(0, wl_dir)
    import loop as wl

    monkeypatch.setenv("VS_ECHO_GUARD", "mdf")
    monkeypatch.setenv("VS_ECHO_MAXLAG_MS", "360")
    monkeypatch.setenv("VS_VAD", "silero")
    monkeypatch.setenv("VS_WHISPER_STT", "stub")
    monkeypatch.setenv("VS_WHISPER_LLM", "stub")
    monkeypatch.setenv("VS_WHISPER_TTS", "stub")
    procs = wl.build_processors(emit=lambda _ev: None, mode="whisper_loop")
    ec = next((p for p in procs if type(p).__name__ == "EchoCancelIn"), None)
    assert ec is not None
    assert ec.L == int(16000 * 360 / 1000)


def test_hands_free_whisper_hallucination_guard_wired():
    """Verify HANDS_FREE_ECHO_DEFAULTS wires Whisper hallucination guard thresholds into FasterWhisperSTT."""
    import os
    from unittest.mock import patch
    from ws_server import HANDS_FREE_ECHO_DEFAULTS, apply_hands_free_echo_defaults
    assert HANDS_FREE_ECHO_DEFAULTS["VS_WHISPER_MAX_NO_SPEECH"] == "0.6"
    assert HANDS_FREE_ECHO_DEFAULTS["VS_WHISPER_MIN_LOGPROB"] == "-1.0"
    assert HANDS_FREE_ECHO_DEFAULTS["VS_WHISPER_LOGPROB_MIN_NO_SPEECH"] == "0.45"
    assert HANDS_FREE_ECHO_DEFAULTS["VS_WHISPER_MAX_COMPRESSION_RATIO"] == "2.4"
    assert HANDS_FREE_ECHO_DEFAULTS["VS_WHISPER_TEMPERATURE"] == "0"
    assert HANDS_FREE_ECHO_DEFAULTS["VS_WHISPER_TRIM_LEAD"] == "1"
    env: dict[str, str] = {}
    apply_hands_free_echo_defaults(env)
    with patch.dict(os.environ, env, clear=False):
        import sys
        from pathlib import Path
        wl_dir = str(Path(__file__).resolve().parent.parent / "whisper_loop")
        if wl_dir not in sys.path:
            sys.path.insert(0, wl_dir)
        from whisper_stt import FasterWhisperSTT
        stt = FasterWhisperSTT()
        assert stt.max_no_speech_prob == 0.6
        assert stt.min_avg_logprob == -1.0
        assert stt.logprob_min_no_speech == 0.45
        assert stt.max_compression_ratio == 2.4
        assert stt.temperature == 0.0
        assert stt.trim_lead_silence is True


def test_acoustic_bargein_fast_dt_trigger_and_reset():
    """Verify AcousticBargeIn triggers dt_fast InterruptionFrame after N high-RMS double-talk frames."""
    from pipecat.frames.frames import InputAudioRawFrame, InterruptionFrame
    from pipecat.processors.frame_processor import FrameDirection
    from ws_server import AcousticBargeIn, BotSpeechMonitor

    async def _run():
        mon = BotSpeechMonitor()
        mon.speaking = True
        bi = AcousticBargeIn(mon, fast_dt_frames=3, fast_dt_min_rms=3500.0)
        pushed = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        bi.push_frame = _capture  # type: ignore[method-assign]
        silence = b"\x00\x00" * 320

        # 2 strong frames followed by 1 weak frame should reset streak (no interruption)
        for rms in (4000.0, 4200.0, 2000.0):
            f = InputAudioRawFrame(audio=silence, sample_rate=16000, num_channels=1)
            f.metadata["vs_dt_rms"] = rms
            await bi.process_frame(f, FrameDirection.DOWNSTREAM)
        assert bi.bargeins == 0
        assert bi.fast_dt_bargeins == 0
        assert mon.speaking is True

        # 3 consecutive strong frames should trigger dt_fast acoustic interruption
        for rms in (3600.0, 5000.0, 6200.0):
            f = InputAudioRawFrame(audio=silence, sample_rate=16000, num_channels=1)
            f.metadata["vs_dt_rms"] = rms
            await bi.process_frame(f, FrameDirection.DOWNSTREAM)
        assert bi.bargeins == 1
        assert bi.fast_dt_bargeins == 1
        assert mon.speaking is False
        inters = [fr for fr in pushed if isinstance(fr, InterruptionFrame)]
        assert len(inters) == 1
        assert inters[0].metadata.get("source") == "acoustic"
        assert inters[0].metadata.get("trigger") == "dt_fast"

    asyncio.run(_run())


def test_hands_free_fast_dt_defaults_wired():
    """Verify HANDS_FREE_ECHO_DEFAULTS wires VS_ACOUSTIC_FAST_DT_FRAMES and VS_ACOUSTIC_FAST_DT_MIN_RMS."""
    import os
    from unittest.mock import patch
    from ws_server import AcousticBargeIn, BotSpeechMonitor, HANDS_FREE_ECHO_DEFAULTS, apply_hands_free_echo_defaults

    assert HANDS_FREE_ECHO_DEFAULTS["VS_ACOUSTIC_FAST_DT_FRAMES"] == "3"
    assert HANDS_FREE_ECHO_DEFAULTS["VS_ACOUSTIC_FAST_DT_MIN_RMS"] == "3500"
    env: dict[str, str] = {}
    apply_hands_free_echo_defaults(env)
    with patch.dict(os.environ, env, clear=False):
        bi = AcousticBargeIn(BotSpeechMonitor())
        assert bi.fast_dt_frames == 3
        assert bi.fast_dt_min_rms == 3500.0


def test_hands_free_vad_stop_secs_default_wired():
    """Verify HANDS_FREE_ECHO_DEFAULTS sets VS_VAD_STOP_SECS=0.3 and wires into Silero VADProcessor."""
    import os
    from unittest.mock import patch
    from ws_server import HANDS_FREE_ECHO_DEFAULTS, apply_hands_free_echo_defaults

    assert HANDS_FREE_ECHO_DEFAULTS["VS_VAD_STOP_SECS"] == "0.3"
    env: dict[str, str] = {}
    apply_hands_free_echo_defaults(env)
    assert env["VS_VAD_STOP_SECS"] == "0.3"
    with patch.dict(os.environ, {**env, "VS_VAD": "silero", "VS_ECHO_GUARD": "off"}, clear=False):
        import loop as wl
        procs = wl.build_processors(emit=lambda _ev: None, mode="whisper_loop")
        vad_proc = next(p for p in procs if type(p).__name__ == "VADProcessor")
        assert vad_proc._vad_controller._vad_analyzer.params.stop_secs == 0.3


def test_acoustic_bargein_fast_dt_tolerates_syllable_dip_and_single_drop_but_rejects_taps():
    """Leaky fast-DT streak tolerates a 20 ms syllable dip and single UL packet drop on 3G speech,
    while still rejecting periodic 2-frame (40 ms) ambient tap/clatter bursts."""
    from pipecat.frames.frames import InputAudioRawFrame, InterruptionFrame
    from pipecat.processors.frame_processor import FrameDirection
    from ws_server import AcousticBargeIn, BotSpeechMonitor

    async def _run():
        silence = b"\x00\x00" * 320

        # 1. Periodic 2-frame ambient taps separated by 8 non-DT frames must never trigger (threshold=5)
        mon1 = BotSpeechMonitor()
        mon1.speaking = True
        bi1 = AcousticBargeIn(mon1, fast_dt_frames=5, fast_dt_min_rms=3500.0)
        bi1.push_frame = lambda *_a, **_kw: asyncio.sleep(0)  # type: ignore[method-assign]
        for _ in range(5):
            for rms in (6000.0, 5500.0, None, None, None, None, None, None, None, None):
                f = InputAudioRawFrame(audio=silence, sample_rate=16000, num_channels=1)
                if rms is not None:
                    f.metadata["vs_dt_rms"] = rms
                await bi1.process_frame(f, FrameDirection.DOWNSTREAM)
        assert bi1.bargeins == 0
        assert mon1.speaking is True

        # 2. Strong speech with 1 inter-syllable dip (2800 RMS >= 0.5*3500) and 1 UL drop (None) triggers fast
        mon2 = BotSpeechMonitor()
        mon2.speaking = True
        bi2 = AcousticBargeIn(mon2, fast_dt_frames=5, fast_dt_min_rms=3500.0)
        pushed2 = []
        async def _cap(frame, direction=FrameDirection.DOWNSTREAM):
            pushed2.append(frame)
        bi2.push_frame = _cap  # type: ignore[method-assign]
        # 2 strong -> 1 syllable dip (holds 2) -> 1 UL drop (decays to 1) -> 4 strong (reaches 5)
        for rms in (12000.0, 9000.0, 2800.0, None, 13000.0, 11000.0, 8000.0, 6000.0):
            f = InputAudioRawFrame(audio=silence, sample_rate=16000, num_channels=1)
            if rms is not None:
                f.metadata["vs_dt_rms"] = rms
            await bi2.process_frame(f, FrameDirection.DOWNSTREAM)
        assert bi2.bargeins == 1
        assert bi2.fast_dt_bargeins == 1
        assert mon2.speaking is False
        assert any(isinstance(fr, InterruptionFrame) and fr.metadata.get("trigger") == "dt_fast" for fr in pushed2)

    asyncio.run(_run())


def test_acoustic_bargein_fast_dt_single_3g_drop_grace_and_tap_rejection():
    """Single 20 ms UL drop after >=2 strong frames holds streak so 5 strong frames fire without
    stalling on 3G; 2nd consecutive miss decays by 2 so tight 2-frame taps never accumulate."""
    from pipecat.frames.frames import InputAudioRawFrame, InterruptionFrame
    from pipecat.processors.frame_processor import FrameDirection
    from ws_server import AcousticBargeIn, BotSpeechMonitor

    async def _run():
        silence = b"\x00\x00" * 320

        # 1. Exact 5 strong frames with 1 UL drop after frame 2 fires immediately on frame 6 (3G speech onset)
        mon1 = BotSpeechMonitor()
        mon1.speaking = True
        bi1 = AcousticBargeIn(mon1, fast_dt_frames=5, fast_dt_min_rms=3500.0)
        pushed1 = []
        async def _cap1(frame, direction=FrameDirection.DOWNSTREAM):
            pushed1.append(frame)
        bi1.push_frame = _cap1  # type: ignore[method-assign]
        for rms in (14000.0, 12000.0, None, 13000.0, 8000.0, 5900.0):
            f = InputAudioRawFrame(audio=silence, sample_rate=16000, num_channels=1)
            if rms is not None:
                f.metadata["vs_dt_rms"] = rms
            await bi1.process_frame(f, FrameDirection.DOWNSTREAM)
        assert bi1.bargeins == 1
        assert bi1.fast_dt_bargeins == 1
        assert any(isinstance(fr, InterruptionFrame) and fr.metadata.get("trigger") == "dt_fast" for fr in pushed1)

        # 2. Tight periodic 2-frame taps separated by only 2 silences still reset to 0 and never trigger
        mon2 = BotSpeechMonitor()
        mon2.speaking = True
        bi2 = AcousticBargeIn(mon2, fast_dt_frames=5, fast_dt_min_rms=3500.0)
        bi2.push_frame = lambda *_a, **_kw: asyncio.sleep(0)  # type: ignore[method-assign]
        for _ in range(6):
            for rms in (6000.0, 5500.0, None, None):
                f = InputAudioRawFrame(audio=silence, sample_rate=16000, num_channels=1)
                if rms is not None:
                    f.metadata["vs_dt_rms"] = rms
                await bi2.process_frame(f, FrameDirection.DOWNSTREAM)
            assert bi2._dt_streak == 0
        assert bi2.bargeins == 0

        # 3. Alternating 1-frame spikes separated by 1 silence never accumulate past 2 and never trigger
        mon3 = BotSpeechMonitor()
        mon3.speaking = True
        bi3 = AcousticBargeIn(mon3, fast_dt_frames=5, fast_dt_min_rms=3500.0)
        bi3.push_frame = lambda *_a, **_kw: asyncio.sleep(0)  # type: ignore[method-assign]
        for _ in range(10):
            for rms in (9000.0, None):
                f = InputAudioRawFrame(audio=silence, sample_rate=16000, num_channels=1)
                if rms is not None:
                    f.metadata["vs_dt_rms"] = rms
                await bi3.process_frame(f, FrameDirection.DOWNSTREAM)
            assert bi3._dt_streak <= 2
        assert bi3.bargeins == 0

        # 4. Frame-2 onset dip/UL-drop after 1st strong frame (1 hit, 1 miss, 4 hits) fires on 1st word
        mon4 = BotSpeechMonitor()
        mon4.speaking = True
        bi4 = AcousticBargeIn(mon4, fast_dt_frames=5, fast_dt_min_rms=3500.0)
        pushed4 = []
        async def _cap4(frame, direction=FrameDirection.DOWNSTREAM):
            pushed4.append(frame)
        bi4.push_frame = _cap4  # type: ignore[method-assign]
        for rms in (6215.0, None, 9169.0, 8053.0, 8774.0, 8577.0):
            f = InputAudioRawFrame(audio=silence, sample_rate=16000, num_channels=1)
            if rms is not None:
                f.metadata["vs_dt_rms"] = rms
            await bi4.process_frame(f, FrameDirection.DOWNSTREAM)
        assert bi4.bargeins == 1
        assert bi4.fast_dt_bargeins == 1
        assert any(isinstance(fr, InterruptionFrame) and fr.metadata.get("trigger") == "dt_fast" for fr in pushed4)

    asyncio.run(_run())


def test_bot_speech_monitor_ignores_stale_inflight_tts_after_dt_fast_bargein():
    """Verify in-flight Turn-1 TTS frames cannot re-arm BotSpeechMonitor after dt_fast barge-in
    and cause a duplicate InterruptionFrame when VADUserStartedSpeakingFrame arrives."""
    from pipecat.frames.frames import (
        InputAudioRawFrame,
        InterruptionFrame,
        TTSAudioRawFrame,
        TTSStartedFrame,
        VADUserStartedSpeakingFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection
    from ws_server import AcousticBargeIn, BotSpeechMonitor, BotSpeechTap

    async def _run():
        mon = BotSpeechMonitor()
        bi = AcousticBargeIn(mon, fast_dt_frames=2, fast_dt_min_rms=3500.0)
        tap = BotSpeechTap(mon)
        pushed = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        bi.push_frame = _capture  # type: ignore[method-assign]
        tap.push_frame = lambda *_a, **_kw: asyncio.sleep(0)  # type: ignore[method-assign]

        # Turn-1 starts speaking (turn_src_id=10)
        t1_start = TTSStartedFrame()
        t1_start.metadata["vs_turn_src_id"] = 10
        await tap.process_frame(t1_start, FrameDirection.DOWNSTREAM)
        assert mon.speaking is True

        # Pre-create an in-flight Turn-1 audio frame (frame.id < upcoming InterruptionFrame.id)
        stale_by_id = TTSAudioRawFrame(audio=b"\x01\x00" * 320, sample_rate=16000, num_channels=1)

        # User barges in via dt_fast (2 strong frames)
        silence = b"\x00\x00" * 320
        for rms in (5000.0, 5200.0):
            f = InputAudioRawFrame(audio=silence, sample_rate=16000, num_channels=1)
            f.metadata["vs_dt_rms"] = rms
            await bi.process_frame(f, FrameDirection.DOWNSTREAM)
        assert bi.bargeins == 1
        assert bi.fast_dt_bargeins == 1
        assert mon.speaking is False

        # Stale Turn-1 frames arriving at BotSpeechTap after dt_fast must NOT re-arm speaking:
        # (a) frame created before InterruptionFrame (stale by frame.id)
        await tap.process_frame(stale_by_id, FrameDirection.DOWNSTREAM)
        assert mon.speaking is False
        # (b) frame created after InterruptionFrame by PiperTTS before InterruptionFrame reached it (stale by vs_turn_src_id)
        stale_by_turn = TTSAudioRawFrame(audio=b"\x01\x00" * 320, sample_rate=16000, num_channels=1)
        stale_by_turn.metadata["vs_turn_src_id"] = 10
        await tap.process_frame(stale_by_turn, FrameDirection.DOWNSTREAM)
        assert mon.speaking is False
        assert mon.stale_frames_ignored == 2

        # Subsequent VADUserStartedSpeakingFrame for the same barge-in must NOT emit a duplicate InterruptionFrame
        await bi.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
        assert bi.bargeins == 1
        inters = [fr for fr in pushed if isinstance(fr, InterruptionFrame)]
        assert len(inters) == 1

        # New Turn-2 TTS frame (newer frame.id AND newer vs_turn_src_id) arms speaking normally
        t2_start = TTSStartedFrame()
        t2_start.metadata["vs_turn_src_id"] = inters[0].id + 1
        await tap.process_frame(t2_start, FrameDirection.DOWNSTREAM)
        assert mon.speaking is True

    asyncio.run(_run())


def test_piper_tts_stamps_turn_src_id_on_tts_frames():
    """Verify PiperTTS propagates vs_turn_src_id from reply TextFrame onto TTS start/audio/stop frames."""
    from types import SimpleNamespace
    from unittest.mock import patch
    from pipecat.frames.frames import TextFrame, TTSAudioRawFrame, TTSStartedFrame, TTSStoppedFrame
    from pipecat.processors.frame_processor import FrameDirection

    wl_dir = str(Path(__file__).resolve().parents[1] / "whisper_loop")
    if wl_dir not in sys.path:
        sys.path.insert(0, wl_dir)
    import piper_tts

    async def _run():
        tts = piper_tts.PiperTTS(pace=False)
        pushed = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        tts.push_frame = _capture  # type: ignore[method-assign]
        fake_voice = SimpleNamespace(
            synthesize=lambda _txt: [SimpleNamespace(audio_int16_bytes=b"\x01\x00" * 320, sample_rate=16000)]
        )
        reply = TextFrame(text="[whisper-llm] Hello there.")
        reply.metadata["vs_turn_src_id"] = 42
        with patch.object(piper_tts, "load_voice", return_value=fake_voice):
            await tts.process_frame(reply, FrameDirection.DOWNSTREAM)

        tts_frames = [f for f in pushed if isinstance(f, (TTSStartedFrame, TTSAudioRawFrame, TTSStoppedFrame))]
        assert len(tts_frames) == 3
        assert all(f.metadata.get("vs_turn_src_id") == 42 for f in tts_frames)

    asyncio.run(_run())


def test_acoustic_bargein_fast_dt_4frame_3g_ul_drop_and_burst_rejection():
    """With fast_dt_frames=4 (80 ms), a short first word losing 1 of 5 frames to 3G UL drop still
    triggers dt_fast on word 1 (avoiding 740-826 ms word-2 fallback), while 2-frame (40 ms) and
    3-frame (60 ms) ambient bursts and alternating 1-frame spikes never false-trigger."""
    from pipecat.frames.frames import InputAudioRawFrame, InterruptionFrame
    from pipecat.processors.frame_processor import FrameDirection
    from ws_server import AcousticBargeIn, BotSpeechMonitor

    async def _run():
        silence = b"\x00\x00" * 320

        # 1. 4 strong frames across a single 3G UL drop (seed=171 pattern) fires on word 1
        mon1 = BotSpeechMonitor()
        mon1.speaking = True
        bi1 = AcousticBargeIn(mon1, fast_dt_frames=4, fast_dt_min_rms=3500.0)
        pushed1 = []
        async def _cap1(frame, direction=FrameDirection.DOWNSTREAM):
            pushed1.append(frame)
        bi1.push_frame = _cap1  # type: ignore[method-assign]
        for rms in (5444.0, 7950.0, 8859.0, None, 8939.0):
            f = InputAudioRawFrame(audio=silence, sample_rate=16000, num_channels=1)
            if rms is not None:
                f.metadata["vs_dt_rms"] = rms
            await bi1.process_frame(f, FrameDirection.DOWNSTREAM)
        assert bi1.bargeins == 1
        assert bi1.fast_dt_bargeins == 1
        assert any(isinstance(fr, InterruptionFrame) and fr.metadata.get("trigger") == "dt_fast" for fr in pushed1)

        # 2. Periodic 3-frame (60 ms) ambient bursts separated by 3 silences never trigger
        mon2 = BotSpeechMonitor()
        mon2.speaking = True
        bi2 = AcousticBargeIn(mon2, fast_dt_frames=4, fast_dt_min_rms=3500.0)
        bi2.push_frame = lambda *_a, **_kw: asyncio.sleep(0)  # type: ignore[method-assign]
        for _ in range(6):
            for rms in (6000.0, 5800.0, 5200.0, None, None, None):
                f = InputAudioRawFrame(audio=silence, sample_rate=16000, num_channels=1)
                if rms is not None:
                    f.metadata["vs_dt_rms"] = rms
                await bi2.process_frame(f, FrameDirection.DOWNSTREAM)
            assert bi2._dt_streak == 0
        assert bi2.bargeins == 0

        # 3. Alternating 1-frame spikes stay capped <=2 and never trigger
        mon3 = BotSpeechMonitor()
        mon3.speaking = True
        bi3 = AcousticBargeIn(mon3, fast_dt_frames=4, fast_dt_min_rms=3500.0)
        bi3.push_frame = lambda *_a, **_kw: asyncio.sleep(0)  # type: ignore[method-assign]
        for _ in range(10):
            for rms in (9000.0, None):
                f = InputAudioRawFrame(audio=silence, sample_rate=16000, num_channels=1)
                if rms is not None:
                    f.metadata["vs_dt_rms"] = rms
                await bi3.process_frame(f, FrameDirection.DOWNSTREAM)
            assert bi3._dt_streak <= 2
        assert bi3.bargeins == 0

    asyncio.run(_run())


def test_ws_client_receives_pipeline_mode_on_connect_and_reconnect():
    """Verify WebSocket clients receive Speak State pipeline.mode over the wire on initial
    connect and on subsequent reconnects (both pipecat and whisper_loop modes), without
    duplicating server-side emit() callbacks."""
    import websockets
    from pipecat.frames.frames import EndFrame
    from pipecat.pipeline.runner import WorkerRunner

    async def _run_for_mode(mode: str):
        port = _free_port()
        observed_events: list[dict] = []
        transport, _pipeline, worker = build_ws_worker(
            host="127.0.0.1",
            port=port,
            mode=mode,
            use_real_local=False,
            emit=observed_events.append,
        )
        ready = asyncio.Event()

        @transport.event_handler("on_websocket_ready")
        async def _on_ready(_transport):
            ready.set()

        runner = WorkerRunner(handle_sigint=False)
        await runner.add_workers(worker)
        server_task = asyncio.create_task(runner.run())

        async def _connect_and_read_mode() -> dict:
            async with websockets.connect(f"ws://127.0.0.1:{port}") as ws:
                raw = await asyncio.wait_for(ws.recv(), timeout=2.0)
                assert isinstance(raw, str)
                return json.loads(raw)

        try:
            await asyncio.wait_for(ready.wait(), timeout=5.0)
            first_msg = await _connect_and_read_mode()
            # Brief yield so disconnect settles before second client connects
            await asyncio.sleep(0.05)
            second_msg = await _connect_and_read_mode()
        finally:
            await worker.queue_frame(EndFrame())
            await asyncio.wait_for(server_task, timeout=5.0)

        return first_msg, second_msg, observed_events

    for mode in ("pipecat", "whisper_loop"):
        first_msg, second_msg, observed = asyncio.run(_run_for_mode(mode))
        assert first_msg == {"type": "pipeline.mode", "mode": mode}
        assert second_msg == {"type": "pipeline.mode", "mode": mode}
        mode_emits = [e for e in observed if e.get("type") == "pipeline.mode"]
        assert len(mode_emits) == 1
        assert mode_emits[0]["mode"] == mode


def test_disconnect_interruption_cleanup_unit():
    """Verify disconnect InterruptionFrame cuts PlaybackRef without wire 'interrupted' JSON,
    drops stale pending SpeakStateForwarder events while keeping pipeline.mode, and BotSpeechTap
    drops stale in-flight TTS frames."""
    from pipecat.frames.frames import (
        ClientConnectedFrame,
        Frame,
        InterruptionFrame,
        OutputTransportMessageUrgentFrame,
        TTSAudioRawFrame,
        TTSStartedFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection
    from ws_server import (
        AcousticBargeIn,
        BotSpeechMonitor,
        BotSpeechTap,
        RawPcmSpeakSerializer,
        SpeakStateForwarder,
    )

    async def _run():
        # 1. RawPcmSpeakSerializer suppresses wire JSON for source="disconnect" while firing on_interruption
        ser = RawPcmSpeakSerializer()
        cut_count = 0

        def _on_cut():
            nonlocal cut_count
            cut_count += 1

        ser.on_interruption = _on_cut
        ser._pending_bargein_ids.append("stale-bid-1")
        ser.reset_session()
        assert ser._pending_bargein_ids == []

        disc = InterruptionFrame()
        disc.metadata["source"] = "disconnect"
        assert await ser.serialize(disc) is None
        assert cut_count == 1

        # Normal client/acoustic interruption still serializes JSON
        norm = InterruptionFrame()
        norm.metadata["source"] = "acoustic"
        assert json.loads(await ser.serialize(norm)) == {"type": "interrupted", "source": "acoustic"}
        assert cut_count == 2

        # 2. SpeakStateForwarder drops stale Turn-1 pending events on disconnect but keeps pipeline.mode
        from pipecat.clocks.system_clock import SystemClock
        from pipecat.processors.frame_processor import FrameProcessorSetup
        from pipecat.utils.asyncio.task_manager import TaskManager

        fwd = SpeakStateForwarder()
        await fwd.setup(FrameProcessorSetup(clock=SystemClock(), task_manager=TaskManager(), pipeline_worker=None))  # type: ignore[arg-type]
        try:
            fwd_out: list[Frame] = []

            async def _fwd_cap(frame, direction=FrameDirection.DOWNSTREAM):
                fwd_out.append(frame)

            fwd.push_frame = _fwd_cap  # type: ignore[method-assign]
            fwd.record({"type": "pipeline.mode", "mode": "pipecat"})
            fwd.record({"type": "tts.chunk_played", "bytes": 640})
            await fwd.process_frame(disc, FrameDirection.DOWNSTREAM)
            # Only the InterruptionFrame itself should have been pushed (no stale tts.chunk_played)
            assert fwd._pending == []
            assert not any(isinstance(f, OutputTransportMessageUrgentFrame) for f in fwd_out)
            assert any(isinstance(f, InterruptionFrame) for f in fwd_out)

            # Next ClientConnectedFrame still receives pipeline.mode
            fwd_out.clear()
            await fwd.process_frame(ClientConnectedFrame(), FrameDirection.DOWNSTREAM)
            msgs = [f.message for f in fwd_out if isinstance(f, OutputTransportMessageUrgentFrame)]
            assert msgs == [{"type": "pipeline.mode", "mode": "pipecat"}]
        finally:
            await fwd.cleanup()

        # 3. BotSpeechTap drops stale in-flight TTS frames after mark_interrupted + AcousticBargeIn.reset()
        mon = BotSpeechMonitor()
        bi = AcousticBargeIn(mon, fast_dt_frames=4, fast_dt_min_rms=3500.0)
        bi._dt_streak = 3
        bi._dt_consec_hits = 2
        bi._dt_misses = 1
        bi._dt_onset_grace_used = True
        bi.reset()
        assert (bi._dt_streak, bi._dt_consec_hits, bi._dt_misses, bi._dt_onset_grace_used) == (0, 0, 0, False)

        tap = BotSpeechTap(mon)
        tap_out: list[Frame] = []

        async def _tap_cap(frame, direction=FrameDirection.DOWNSTREAM):
            tap_out.append(frame)

        tap.push_frame = _tap_cap  # type: ignore[method-assign]
        t1_start = TTSStartedFrame()
        t1_start.metadata["vs_turn_src_id"] = 10
        await tap.process_frame(t1_start, FrameDirection.DOWNSTREAM)
        assert mon.speaking is True

        stale_audio = TTSAudioRawFrame(audio=b"\x01\x00" * 320, sample_rate=16000, num_channels=1)
        stale_audio.metadata["vs_turn_src_id"] = 10
        inter = InterruptionFrame()
        inter.metadata["source"] = "disconnect"
        mon.mark_interrupted(inter.id)
        assert mon.speaking is False

        tap_out.clear()
        await tap.process_frame(stale_audio, FrameDirection.DOWNSTREAM)
        assert tap_out == []
        assert mon.stale_frames_ignored == 1

    asyncio.run(_run())


def test_ws_mid_speech_disconnect_and_fast_reconnect_zero_stale_audio():
    """Live loopback WS test via build_ws_processors: disconnecting mid-TTS must fire
    build_ws_processors' on_client_disconnected handler, cut queued playback, and leave
    a fast-reconnecting client with 0B of stale Turn-1 audio and only pipeline.mode."""
    from pipecat.frames.frames import (
        Frame,
        TTSAudioRawFrame,
        TTSStartedFrame,
        TTSStoppedFrame,
        TranscriptionFrame,
    )
    from pipecat.pipeline.pipeline import Pipeline
    from pipecat.pipeline.worker import PipelineParams, PipelineWorker
    from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
    from ws_server import build_ws_processors, build_ws_transport

    class _LongStubTTS(FrameProcessor):
        """Emits 60 x 20ms PCM chunks (1.2s) on TranscriptionFrame so ws1 can disconnect mid-stream."""

        def __init__(self, **kwargs):
            super().__init__(**kwargs)
            self._task: asyncio.Task | None = None
            self.interrupted_by_disconnect: bool = False

        async def _stream_audio(self, src_id: int) -> None:
            start = TTSStartedFrame()
            start.metadata["vs_turn_src_id"] = src_id
            await self.push_frame(start, FrameDirection.DOWNSTREAM)
            chunk = b"\x10\x00" * 320
            for _ in range(60):
                af = TTSAudioRawFrame(audio=chunk, sample_rate=16000, num_channels=1)
                af.metadata["vs_turn_src_id"] = src_id
                await self.push_frame(af, FrameDirection.DOWNSTREAM)
                await asyncio.sleep(0.015)
            stop = TTSStoppedFrame()
            stop.metadata["vs_turn_src_id"] = src_id
            await self.push_frame(stop, FrameDirection.DOWNSTREAM)

        async def process_frame(self, frame: Frame, direction: FrameDirection):
            await super().process_frame(frame, direction)
            if isinstance(frame, InterruptionFrame):
                if (getattr(frame, "metadata", None) or {}).get("source") == "disconnect":
                    self.interrupted_by_disconnect = True
                if self._task is not None and not self._task.done():
                    self._task.cancel()
                    try:
                        await self._task
                    except asyncio.CancelledError:
                        pass
                await self.push_frame(frame, direction)
                return
            await self.push_frame(frame, direction)
            if isinstance(frame, TranscriptionFrame):
                if self._task is not None and not self._task.done():
                    self._task.cancel()
                self._task = asyncio.create_task(self._stream_audio(frame.id))

    port = _free_port()

    async def _run():
        transport = build_ws_transport(host="127.0.0.1", port=port)
        procs = build_ws_processors(
            transport=transport,
            mode="pipecat",
            use_real_local=False,
            forward_speak_events=True,
        )
        long_tts = _LongStubTTS()
        procs = [long_tts if type(p).__name__ == "StubTTS" else p for p in procs]
        pipeline = Pipeline(procs)
        worker = PipelineWorker(
            pipeline,
            params=PipelineParams(audio_in_sample_rate=16000, audio_out_sample_rate=16000),
            enable_rtvi=False,
        )
        ready = asyncio.Event()

        @transport.event_handler("on_websocket_ready")
        async def _on_ready(_t):
            ready.set()

        runner = WorkerRunner(handle_sigint=False)
        await runner.add_workers(worker)
        server_task = asyncio.create_task(runner.run())
        try:
            await asyncio.wait_for(ready.wait(), timeout=5.0)
            c1_audio = 0
            async with websockets.connect(f"ws://127.0.0.1:{port}") as ws1:
                await ws1.send(json.dumps({"type": "text", "text": "long turn one"}))
                deadline = asyncio.get_running_loop().time() + 3.0
                while asyncio.get_running_loop().time() < deadline:
                    msg = await asyncio.wait_for(ws1.recv(), timeout=1.0)
                    if isinstance(msg, bytes):
                        c1_audio += len(msg)
                        if c1_audio >= 640:
                            break
            assert c1_audio >= 640
            await asyncio.sleep(0.02)
            assert long_tts.interrupted_by_disconnect is True

            c2_audio = 0
            c2_json: list[dict] = []
            async with websockets.connect(f"ws://127.0.0.1:{port}") as ws2:
                deadline = asyncio.get_running_loop().time() + 0.5
                while asyncio.get_running_loop().time() < deadline:
                    try:
                        msg = await asyncio.wait_for(ws2.recv(), timeout=0.15)
                    except asyncio.TimeoutError:
                        break
                    if isinstance(msg, bytes):
                        c2_audio += len(msg)
                    else:
                        c2_json.append(json.loads(msg))
            assert c2_audio == 0, f"expected 0B stale Turn-1 audio on reconnect, got {c2_audio}B"
            assert [m.get("type") for m in c2_json] == ["pipeline.mode"], f"unexpected reconnect events: {c2_json}"
        finally:
            await worker.cancel()
            await asyncio.wait_for(server_task, timeout=5.0)

    asyncio.run(_run())


def test_ws_disconnect_handler_resets_echo_cancel_state():
    """build_ws_processors disconnect hook must call EchoCancelIn.reset(clear_ref=True) so
    a reconnecting client on a new room/route starts with clean MDF weights, lag, ERL, and PlaybackRef."""
    from ws_server import build_ws_processors, build_ws_transport

    class _FakeRef:
        def __init__(self):
            self.cuts = 0
        def cut(self):
            self.cuts += 1

    class _FakeEchoCancel:
        def __init__(self):
            self.ref = _FakeRef()
            self.resets: list[bool] = []
        def reset(self, clear_ref: bool = True) -> None:
            self.resets.append(clear_ref)

    async def _run():
        transport = build_ws_transport(host="127.0.0.1", port=0)
        # Exercise real disconnect handler wiring directly with a fake EchoCancelIn
        pushed: list = []
        async def _fake_push(frame, direction=None):
            pushed.append(frame)
        transport.input().push_frame = _fake_push  # type: ignore[method-assign]

        # Build once to register the transport disconnect wrapper, then swap ec_ref via real_local=False
        # and verify _vs_disconnect_cb resets EchoCancelIn when present in real_local mode.
        build_ws_processors(transport=transport, mode="pipecat", use_real_local=False)
        assert hasattr(transport, "_vs_disconnect_cb")

        # Also test hands_free=True real_local=True processor graph has EchoCancelIn wired to disconnect reset
        import os
        from ws_server import HANDS_FREE_ECHO_DEFAULTS
        env_keys = (*HANDS_FREE_ECHO_DEFAULTS.keys(), "VS_VAD")
        saved = {k: os.environ.get(k) for k in env_keys}
        for k in HANDS_FREE_ECHO_DEFAULTS:
            os.environ.pop(k, None)
        os.environ["VS_VAD"] = "silero"
        try:
            transport2 = build_ws_transport(host="127.0.0.1", port=0)
            procs = build_ws_processors(
                transport=transport2, mode="pipecat", use_real_local=True, hands_free=True
            )
            ec = next((p for p in procs if type(p).__name__ == "EchoCancelIn"), None)
            assert ec is not None
            # Dirty EchoCancelIn + PlaybackRef state to simulate converged Session 1
            ec.last_lag = 640
            ec._level_erl = 0.015
            ec._aec_converged = True
            ec.guard.Wf[:] = 1.0 + 0.0j
            ec.ref.write(b"\x10\x00" * 320, 16000)
            assert len(ec.ref.segs) == 1

            pushed2: list = []
            async def _fake_push2(frame, direction=None):
                pushed2.append(frame)
            transport2.input().push_frame = _fake_push2  # type: ignore[method-assign]

            await transport2._vs_disconnect_cb()  # type: ignore[attr-defined]
            assert ec.last_lag is None
            assert ec._level_erl is None
            assert ec._aec_converged is False
            assert float(abs(ec.guard.Wf).sum()) == 0.0
            assert ec.ref.segs == [] and ec.ref.cut_active is True
            assert any(
                isinstance(f, InterruptionFrame) and (f.metadata or {}).get("source") == "disconnect"
                for f in pushed2
            )
        finally:
            for k, v in saved.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v

    asyncio.run(_run())


def test_reset_vad_processor_and_ws_disconnect_resets_vad_and_stt(monkeypatch):
    """Verify reset_vad_processor zeroes VADController/VADAnalyzer/Silero states and
    build_ws_processors' disconnect callback resets both VADProcessor and FasterWhisperSTT."""
    from types import SimpleNamespace
    from pipecat.audio.vad.vad_analyzer import VADState
    from ws_server import build_ws_processors, build_ws_transport, reset_vad_processor

    monkeypatch.setenv("VS_VAD", "silero")
    monkeypatch.setenv("VS_WHISPER_STT", "faster")
    monkeypatch.setenv("VS_WHISPER_LLM", "stub")
    monkeypatch.setenv("VS_WHISPER_TTS", "stub")
    monkeypatch.setenv("VS_ECHO_GUARD", "off")

    async def _run():
        transport = build_ws_transport(host="127.0.0.1", port=_free_port())
        procs = build_ws_processors(transport=transport, mode="pipecat", use_real_local=True)
        vad = next(p for p in procs if type(p).__name__ == "VADProcessor")
        stt = next(p for p in procs if type(p).__name__ == "FasterWhisperSTT")

        # Mutate VAD and STT into mid-utterance state
        ctrl = vad._vad_controller
        ana = ctrl._vad_analyzer
        ctrl._vad_state = VADState.SPEAKING
        ctrl._speech_activity_time = 123.0
        ana._vad_buffer = b"\x01\x02" * 100
        ana._vad_state = VADState.SPEAKING
        ana._vad_starting_count = 3
        ana._vad_stopping_count = 2
        ana._prev_volume = 0.85
        ana._windows_since_reset = 42
        ana._low_confidence_windows = 5
        model_resets = 0
        orig_reset = ana._model.reset_states

        def _count_reset():
            nonlocal model_resets
            model_resets += 1
            orig_reset()

        ana._model.reset_states = _count_reset

        stt._buf.extend(b"\x10\x00" * 640)
        stt._commit = 320
        stt._in_speech = True
        stt._voiced = True
        stt._voiced_ms = 200.0
        stt._silent_ms = 100.0

        pushed = []

        async def _fake_push(frame, direction=None):
            pushed.append(frame)

        transport.input().push_frame = _fake_push  # type: ignore[method-assign]

        cb = getattr(transport, "_vs_disconnect_cb", None)
        assert cb is not None
        await cb()

        assert ctrl._vad_state == VADState.QUIET
        assert ctrl._speech_activity_time == 0
        assert ana._vad_buffer == b""
        assert ana._vad_state == VADState.QUIET
        assert ana._vad_starting_count == 0
        assert ana._vad_stopping_count == 0
        assert ana._prev_volume == 0.0
        assert ana._windows_since_reset == 0
        assert ana._low_confidence_windows == 0
        assert model_resets == 1

        assert len(stt._buf) == 0
        assert stt._commit == 0
        assert stt._in_speech is False
        assert stt._voiced is False
        assert stt._voiced_ms == 0.0
        assert stt._silent_ms == 0.0
        assert any(isinstance(f, InterruptionFrame) and f.metadata.get("source") == "disconnect" for f in pushed)

        # Also verify reset_vad_processor handles minimal/stub VAD cleanly
        stub_vad = SimpleNamespace(_vad_controller=None)
        await reset_vad_processor(stub_vad)

    asyncio.run(_run())


def test_ws_mid_utterance_disconnect_fast_reconnect_no_bleed(monkeypatch):
    """Live loopback WS test with real Silero VAD + faster-whisper STT:
    disconnecting mid-utterance must not fuse Session 1's partial speech into Session 2's
    fast-reconnecting utterance and must not fire a phantom transcript after idle timeout."""
    import websockets
    from pipecat.frames.frames import EndFrame
    from pipecat.pipeline.runner import WorkerRunner
    from ws_server import build_ws_worker, resample_pcm16_mono

    wl_dir = str(Path(__file__).resolve().parents[1] / "whisper_loop")
    if wl_dir not in sys.path:
        sys.path.insert(0, wl_dir)
    from piper_tts import load_voice
    from whisper_stt import load_model

    monkeypatch.setenv("VS_VAD", "silero")
    monkeypatch.setenv("VS_WHISPER_STT", "faster")
    monkeypatch.setenv("VS_WHISPER_LLM", "stub")
    monkeypatch.setenv("VS_WHISPER_TTS", "stub")
    monkeypatch.setenv("VS_WHISPER_PREFIX", "1")
    monkeypatch.setenv("VS_WHISPER_TRIM_LEAD", "1")
    monkeypatch.setenv("VS_ECHO_GUARD", "off")

    load_model("tiny.en")
    voice = load_voice()

    def _synth_16k(text: str) -> bytes:
        chunks = list(voice.synthesize(text))
        sr = chunks[0].sample_rate
        raw = b"".join(c.audio_int16_bytes for c in chunks)
        return resample_pcm16_mono(raw, sr, 16000)

    clip1 = _synth_16k("Please schedule an urgent meeting with the engineering team tomorrow morning.")
    clip2 = _synth_16k("Hello world.")
    mid1 = clip1[: int(16000 * 1.3) * 2]
    sil_1000 = b"\x00\x00" * int(16000 * 1.0)

    port = _free_port()

    async def _run():
        transport, pipeline, worker = build_ws_worker(
            host="127.0.0.1", port=port, mode="pipecat", use_real_local=True
        )
        ready = asyncio.Event()

        @transport.event_handler("on_websocket_ready")
        async def _on_ready(_t):
            ready.set()

        runner = WorkerRunner(handle_sigint=False)
        await runner.add_workers(worker)
        server_task = asyncio.create_task(runner.run())
        try:
            await asyncio.wait_for(ready.wait(), timeout=5.0)
            stt = next(p for p in pipeline._processors if type(p).__name__ == "FasterWhisperSTT")
            url = f"ws://127.0.0.1:{port}"

            # Session 1 disconnects mid-utterance
            async with websockets.connect(url) as ws1:
                for i in range(0, len(mid1), 640):
                    await ws1.send(mid1[i : i + 640])
                    await asyncio.sleep(0.015)
            await asyncio.sleep(0.06)

            # Session 2 fast-reconnects and speaks "Hello world."
            async with websockets.connect(url) as ws2:
                payload = clip2 + sil_1000
                for i in range(0, len(payload), 640):
                    await ws2.send(payload[i : i + 640])
                    await asyncio.sleep(0.015)
                await asyncio.sleep(0.7)

            assert len(stt.transcripts) == 1, f"expected 1 clean transcript, got {stt.transcripts}"
            t_lower = stt.transcripts[0].lower()
            assert "hello" in t_lower and "world" in t_lower, f"unexpected transcript: {stt.transcripts}"
            assert "schedule" not in t_lower and "urgent" not in t_lower, f"Session 1 bleed: {stt.transcripts}"

            # Session 3 disconnects mid-utterance with no reconnect; wait past 1.0s audio_idle_timeout
            async with websockets.connect(url) as ws3:
                for i in range(0, len(mid1), 640):
                    await ws3.send(mid1[i : i + 640])
                    await asyncio.sleep(0.015)
            await asyncio.sleep(1.3)
            assert len(stt.transcripts) == 1, f"phantom transcript after disconnect: {stt.transcripts}"
        finally:
            await worker.queue_frame(EndFrame())
            await asyncio.wait_for(server_task, timeout=5.0)

    asyncio.run(_run())


def test_ws_disconnect_resets_turn_gate_and_local_llm_no_phantom_reply(monkeypatch):
    """Live loopback WS test with real LocalLLM + PiperTTS + TurnGate(VS_TURN_GRACE_MS=150):
    1) Disconnecting inside TurnGate's grace window must cancel the pending release (0 phantom
       LLM/TTS replies after disconnect).
    2) Disconnecting mid-LocalLLM generation and fast-reconnecting must not leak Client 1 audio
       or tokens into Client 2 and must deliver a clean Turn 2 reply."""
    import time
    import websockets
    from pipecat.frames.frames import EndFrame
    from pipecat.pipeline.runner import WorkerRunner
    from ws_server import build_ws_worker

    monkeypatch.setenv("VS_VAD", "silero")
    monkeypatch.setenv("VS_WHISPER_STT", "faster")
    monkeypatch.setenv("VS_WHISPER_LLM", "llama")
    monkeypatch.setenv("VS_WHISPER_TTS", "piper")
    monkeypatch.setenv("VS_TURN_GRACE_MS", "150")
    monkeypatch.setenv("VS_ECHO_GUARD", "off")

    port = _free_port()

    async def _run():
        transport, pipeline, worker = build_ws_worker(
            host="127.0.0.1", port=port, mode="pipecat", use_real_local=True
        )
        ready = asyncio.Event()

        @transport.event_handler("on_websocket_ready")
        async def _on_ready(_t):
            ready.set()

        runner = WorkerRunner(handle_sigint=False)
        await runner.add_workers(worker)
        server_task = asyncio.create_task(runner.run())
        try:
            await asyncio.wait_for(ready.wait(), timeout=5.0)
            tg = next(p for p in pipeline._processors if type(p).__name__ == "TurnGate")
            llm = next(p for p in pipeline._processors if type(p).__name__ == "LocalLLM")
            tts = next(p for p in pipeline._processors if type(p).__name__ == "PiperTTS")
            url = f"ws://127.0.0.1:{port}"

            # 1) Disconnect inside 150 ms TurnGate grace window -> 0 phantom release / LLM / TTS
            async with websockets.connect(url) as ws1:
                await asyncio.wait_for(ws1.recv(), timeout=2.0)  # pipeline.mode
                await ws1.send(json.dumps({"type": "text", "text": "Count from one to ten."}))
                await asyncio.sleep(0.04)
            await asyncio.sleep(0.45)
            assert tg.released == 0, f"phantom TurnGate release after disconnect: {tg.released}"
            assert llm.replies == [], f"phantom LLM reply after disconnect: {llm.replies}"
            assert tts.chunks_pushed == 0, f"phantom TTS chunks after disconnect: {tts.chunks_pushed}"

            # 2) Disconnect mid-LLM generation + fast reconnect -> 0 pre-T2 audio bleed, clean T2 reply
            async with websockets.connect(url) as ws2:
                await asyncio.wait_for(ws2.recv(), timeout=2.0)  # pipeline.mode
                await ws2.send(json.dumps({"type": "text", "text": "Explain the solar system in detail."}))
                await asyncio.sleep(0.28)
            pre_t2_audio = 0
            t2_audio = 0
            async with websockets.connect(url) as ws3:
                t_end = time.perf_counter() + 0.35
                while time.perf_counter() < t_end:
                    try:
                        m = await asyncio.wait_for(ws3.recv(), timeout=0.05)
                        if isinstance(m, bytes):
                            pre_t2_audio += len(m)
                    except asyncio.TimeoutError:
                        pass
                await ws3.send(json.dumps({"type": "text", "text": "Say hello."}))
                t_end2 = time.perf_counter() + 4.0
                while time.perf_counter() < t_end2:
                    try:
                        m = await asyncio.wait_for(ws3.recv(), timeout=0.2)
                        if isinstance(m, bytes):
                            t2_audio += len(m)
                        else:
                            ev = json.loads(m)
                            if ev.get("type") == "tts.end":
                                break
                    except asyncio.TimeoutError:
                        pass
            assert pre_t2_audio == 0, f"Client 1 audio leaked into Client 2: {pre_t2_audio} B"
            assert t2_audio > 0, "Client 2 did not receive TTS audio after reconnect"
            assert llm.errors == 0
        finally:
            await worker.queue_frame(EndFrame())
            await asyncio.wait_for(server_task, timeout=5.0)

    asyncio.run(_run())


def test_ws_disconnect_resets_piper_tts_and_speak_state_bridge(monkeypatch):
    """Live loopback WS test with real LocalLLM + PiperTTS + SpeakStateBridge:
    1) Disconnecting mid-PiperTTS synchronously resets PiperTTS and SpeakStateBridge
       (utterance_id=None, speech_end_t=None, tts.speaking=False).
    2) A late bus bargein targeting Client 1's utterance_id is ignored as stale.
    3) Fast-reconnecting Client 2 gets a clean monotonic utterance_id ('utt-2'),
       zero pre-turn audio bleed, and stt.final latency_ms=0 (no stale Client 1 clock)."""
    import time
    import websockets
    from pipecat.frames.frames import EndFrame
    from pipecat.pipeline.runner import WorkerRunner
    from ws_server import build_ws_worker

    monkeypatch.setenv("VS_VAD", "silero")
    monkeypatch.setenv("VS_WHISPER_STT", "faster")
    monkeypatch.setenv("VS_WHISPER_LLM", "llama")
    monkeypatch.setenv("VS_WHISPER_TTS", "piper")
    monkeypatch.setenv("VS_ECHO_GUARD", "off")

    port = _free_port()

    async def _run():
        transport, pipeline, worker = build_ws_worker(
            host="127.0.0.1", port=port, mode="pipecat", use_real_local=True
        )
        ready = asyncio.Event()

        @transport.event_handler("on_websocket_ready")
        async def _on_ready(_t):
            ready.set()

        runner = WorkerRunner(handle_sigint=False)
        await runner.add_workers(worker)
        server_task = asyncio.create_task(runner.run())
        try:
            await asyncio.wait_for(ready.wait(), timeout=5.0)
            bridge = next(p for p in pipeline._processors if type(p).__name__ == "SpeakStateBridge")
            tts = next(p for p in pipeline._processors if type(p).__name__ == "PiperTTS")
            url = f"ws://127.0.0.1:{port}"

            # 1) Client 1 starts TTS, has vad.speech_end set, disconnects mid-TTS
            utt1_id = None
            async with websockets.connect(url) as ws1:
                await asyncio.wait_for(ws1.recv(), timeout=2.0)  # pipeline.mode
                bridge.state.on_speak_event({"type": "vad.speech_end"})
                await ws1.send(json.dumps({"type": "text", "text": "Count slowly from one to twenty."}))
                while True:
                    m = await asyncio.wait_for(ws1.recv(), timeout=4.0)
                    if isinstance(m, str):
                        ev = json.loads(m)
                        if ev.get("type") == "tts.start":
                            utt1_id = ev.get("utterance_id")
                    elif isinstance(m, bytes):
                        break
            await asyncio.sleep(0.2)
            assert utt1_id == "utt-1", f"unexpected Client 1 utterance_id: {utt1_id!r}"
            assert bridge.state.utterance_id is None, f"stale utterance_id after disconnect: {bridge.state.utterance_id!r}"
            assert bridge.state.speech_end_t is None, f"stale speech_end_t after disconnect: {bridge.state.speech_end_t!r}"
            assert tts.speaking is False, "PiperTTS.speaking remained True after disconnect"

            # 2) Late bus bargein for Client 1's utterance must be ignored as stale
            assert await bridge.handle_speak_event({"type": "bargein", "tts_utterance_id": utt1_id}) is False
            assert bridge.state.stale_bargeins == 1

            # 3) Client 2 reconnects: 0 pre-turn bleed, monotonic utterance_id ('utt-2'), stt latency_ms=0
            pre_t2_audio = 0
            t2_audio = 0
            t2_utt_id = None
            t2_stt_latency = None
            async with websockets.connect(url) as ws2:
                t_end = time.perf_counter() + 0.25
                while time.perf_counter() < t_end:
                    try:
                        m = await asyncio.wait_for(ws2.recv(), timeout=0.05)
                        if isinstance(m, bytes):
                            pre_t2_audio += len(m)
                    except asyncio.TimeoutError:
                        pass
                await ws2.send(json.dumps({"type": "text", "text": "Say hello."}))
                t_end2 = time.perf_counter() + 4.0
                while time.perf_counter() < t_end2:
                    try:
                        m = await asyncio.wait_for(ws2.recv(), timeout=0.2)
                        if isinstance(m, bytes):
                            t2_audio += len(m)
                        else:
                            ev = json.loads(m)
                            if ev.get("type") == "stt.final":
                                t2_stt_latency = ev.get("latency_ms")
                            elif ev.get("type") == "tts.start":
                                t2_utt_id = ev.get("utterance_id")
                            elif ev.get("type") == "tts.end":
                                break
                    except asyncio.TimeoutError:
                        pass
            assert pre_t2_audio == 0, f"Client 1 audio leaked into Client 2: {pre_t2_audio} B"
            assert t2_audio > 0, "Client 2 did not receive TTS audio"
            assert t2_utt_id == "utt-2", f"expected monotonic utt-2, got {t2_utt_id!r}"
            assert t2_stt_latency == 0, f"expected stt.final latency_ms=0 after disconnect reset, got {t2_stt_latency}"
        finally:
            await worker.queue_frame(EndFrame())
            await asyncio.wait_for(server_task, timeout=5.0)

    asyncio.run(_run())


def test_bot_speech_tap_precedes_speak_state_bridge_and_handles_upstream_interruption(monkeypatch):
    """Verify BotSpeechTap sits before SpeakStateBridge in real_local mode so stale TTS frames
    never trigger phantom SpeakStateBridge events, and upstream InterruptionFrames cut monitor."""
    from pipecat.frames.frames import InterruptionFrame, TTSAudioRawFrame, TTSStartedFrame
    from pipecat.processors.frame_processor import FrameDirection
    from speak_state_bridge import SpeakStateBridge
    from ws_server import BotSpeechMonitor, BotSpeechTap, build_ws_processors, build_ws_transport

    monkeypatch.setenv("VS_VAD", "silero")
    monkeypatch.setenv("VS_WHISPER_STT", "stub")
    monkeypatch.setenv("VS_WHISPER_LLM", "stub")
    monkeypatch.setenv("VS_WHISPER_TTS", "stub")
    monkeypatch.setenv("VS_ECHO_GUARD", "off")

    transport = build_ws_transport(host="127.0.0.1", port=_free_port())
    procs = build_ws_processors(transport=transport, mode="pipecat", use_real_local=True)
    names = [type(p).__name__ for p in procs]
    tap_idx = names.index("BotSpeechTap")
    bridge_idx = names.index("SpeakStateBridge")
    assert tap_idx == bridge_idx - 1, f"expected BotSpeechTap right before SpeakStateBridge, got {names}"

    async def _run():
        from pipecat.clocks.system_clock import SystemClock
        from pipecat.processors.frame_processor import FrameProcessorSetup
        from pipecat.utils.asyncio.task_manager import TaskManager

        setup = FrameProcessorSetup(clock=SystemClock(), task_manager=TaskManager(), pipeline_worker=None)  # type: ignore[arg-type]

        emitted: list[dict] = []
        mon = BotSpeechMonitor()
        tap = BotSpeechTap(mon)
        bridge = SpeakStateBridge(emit=emitted.append, mode="pipecat")
        await tap.setup(setup)
        await bridge.setup(setup)
        try:
            bridge.announce_mode()
            emitted.clear()

            async def _tap_to_bridge(frame, direction=FrameDirection.DOWNSTREAM):
                if direction == FrameDirection.DOWNSTREAM:
                    await bridge.process_frame(frame, direction)

            async def _noop(_frame, _direction=FrameDirection.DOWNSTREAM):
                pass

            tap.push_frame = _tap_to_bridge  # type: ignore[method-assign]
            bridge.push_frame = _noop  # type: ignore[method-assign]

            # Stale frames created before disconnect InterruptionFrame
            stale_start = TTSStartedFrame()
            stale_audio = TTSAudioRawFrame(audio=b"\x01\x00" * 320, sample_rate=16000, num_channels=1)
            inter = InterruptionFrame()
            inter.metadata["source"] = "disconnect"

            mon.mark_interrupted(inter.id)
            bridge.reset()

            await tap.process_frame(stale_start, FrameDirection.DOWNSTREAM)
            await tap.process_frame(stale_audio, FrameDirection.DOWNSTREAM)
            assert emitted == [], f"phantom SpeakStateBridge events leaked: {emitted}"
            assert bridge.state.utterance_id is None
            assert mon.stale_frames_ignored == 2

            # Arm speaking with fresh turn, then verify UPSTREAM InterruptionFrame (bus barge-in) cuts monitor
            fresh_start = TTSStartedFrame()
            await tap.process_frame(fresh_start, FrameDirection.DOWNSTREAM)
            assert mon.speaking is True
            up_inter = InterruptionFrame()
            await tap.process_frame(up_inter, FrameDirection.UPSTREAM)
            assert mon.speaking is False
            assert mon._cut_below_id >= up_inter.id
        finally:
            await tap.cleanup()
            await bridge.cleanup()

    asyncio.run(_run())


def test_ws_rapid_multi_reconnect_pipeline_mode_and_bargein(monkeypatch):
    """Live loopback WS test across 3 rapid reconnect cycles:
    Client 1 disconnects mid-speech -> Client 2 immediately reconnects, receives pipeline.mode
    first with zero Client 1 bleed, and barges in on its first utterance -> Client 3 immediately
    reconnects and receives pipeline.mode cleanly."""
    import json
    import websockets
    from pipecat.frames.frames import EndFrame
    from pipecat.pipeline.runner import WorkerRunner
    from ws_server import build_ws_worker

    monkeypatch.setenv("VS_VAD", "silero")
    monkeypatch.setenv("VS_WHISPER_STT", "stub")
    monkeypatch.setenv("VS_WHISPER_LLM", "local")
    monkeypatch.setenv("VS_WHISPER_TTS", "piper")
    monkeypatch.setenv("VS_ECHO_GUARD", "off")

    port = _free_port()

    async def _run():
        transport, _pipeline, worker = build_ws_worker(
            host="127.0.0.1", port=port, mode="pipecat", use_real_local=True
        )
        ready = asyncio.Event()

        @transport.event_handler("on_websocket_ready")
        async def _on_ready(_t):
            ready.set()

        runner = WorkerRunner(handle_sigint=False)
        await runner.add_workers(worker)
        server_task = asyncio.create_task(runner.run())
        try:
            await asyncio.wait_for(ready.wait(), timeout=5.0)
            url = f"ws://127.0.0.1:{port}"

            # Client 1: connect -> pipeline.mode -> trigger TTS -> disconnect mid-speech
            async with websockets.connect(url) as ws1:
                m1 = json.loads(await asyncio.wait_for(ws1.recv(), timeout=3.0))
                assert m1 == {"type": "pipeline.mode", "mode": "pipecat"}
                await ws1.send(json.dumps({"type": "text", "text": "Count slowly from one to ten."}))
                got_audio = False
                for _ in range(40):
                    msg = await asyncio.wait_for(ws1.recv(), timeout=8.0)
                    if isinstance(msg, (bytes, bytearray)) and len(msg) > 0:
                        got_audio = True
                        break
                assert got_audio, "Client 1 never received initial TTS audio"

            # Immediate Client 2 reconnect (minimal 20 ms gap)
            await asyncio.sleep(0.02)
            async with websockets.connect(url) as ws2:
                # First JSON frame must be pipeline.mode, with no stale Client 1 audio before it
                first_msg = await asyncio.wait_for(ws2.recv(), timeout=3.0)
                assert isinstance(first_msg, str), f"Client 2 got stale binary audio before pipeline.mode: {len(first_msg)}B"
                assert json.loads(first_msg) == {"type": "pipeline.mode", "mode": "pipecat"}

                # Trigger TTS on Client 2, receive first audio chunk, then barge in
                await ws2.send(json.dumps({"type": "text", "text": "Explain how sound waves travel through air."}))
                c2_audio = False
                for _ in range(40):
                    msg = await asyncio.wait_for(ws2.recv(), timeout=8.0)
                    if isinstance(msg, (bytes, bytearray)) and len(msg) > 0:
                        c2_audio = True
                        break
                assert c2_audio, "Client 2 never received TTS audio"

                await ws2.send(json.dumps({"type": "bargein", "id": "b-c2"}))
                got_inter = False
                for _ in range(30):
                    msg = await asyncio.wait_for(ws2.recv(), timeout=3.0)
                    if isinstance(msg, str):
                        parsed = json.loads(msg)
                        if parsed.get("type") == "interrupted" and parsed.get("id") == "b-c2":
                            got_inter = True
                            break
                assert got_inter, "Client 2 barge-in did not return interrupted ack"

            # Immediate Client 3 reconnect
            await asyncio.sleep(0.02)
            async with websockets.connect(url) as ws3:
                first_msg3 = await asyncio.wait_for(ws3.recv(), timeout=3.0)
                assert isinstance(first_msg3, str), f"Client 3 got stale binary audio before pipeline.mode: {len(first_msg3)}B"
                assert json.loads(first_msg3) == {"type": "pipeline.mode", "mode": "pipecat"}
        finally:
            await worker.queue_frame(EndFrame())
            await asyncio.wait_for(server_task, timeout=5.0)

    asyncio.run(_run())


def test_ws_user_resumes_speaking_during_pre_tts_llm_generation_no_bot_talkover(monkeypatch):
    """Live loopback WS test with real LocalLLM + PiperTTS:
    When the user resumes speaking (VADUserStartedSpeakingFrame) during LocalLLM pre-TTS
    generation (before TTSStartedFrame, while BotSpeechMonitor.speaking is False so
    AcousticBargeIn does not emit InterruptionFrame), LocalLLM cancels Turn 1 with zero
    TTS audio sent over the WebSocket, and Turn 2 still replies cleanly."""
    import time
    import websockets
    from pipecat.frames.frames import EndFrame, VADUserStartedSpeakingFrame
    from pipecat.pipeline.runner import WorkerRunner
    from ws_server import build_ws_worker

    monkeypatch.setenv("VS_VAD", "silero")
    monkeypatch.setenv("VS_WHISPER_STT", "stub")
    monkeypatch.setenv("VS_WHISPER_LLM", "llama")
    monkeypatch.setenv("VS_WHISPER_TTS", "piper")
    monkeypatch.setenv("VS_ECHO_GUARD", "off")

    port = _free_port()

    async def _run():
        transport, pipeline, worker = build_ws_worker(
            host="127.0.0.1", port=port, mode="pipecat", use_real_local=True
        )
        ready = asyncio.Event()

        @transport.event_handler("on_websocket_ready")
        async def _on_ready(_t):
            ready.set()

        runner = WorkerRunner(handle_sigint=False)
        await runner.add_workers(worker)
        server_task = asyncio.create_task(runner.run())
        try:
            await asyncio.wait_for(ready.wait(), timeout=5.0)
            llm = next(p for p in pipeline._processors if type(p).__name__ == "LocalLLM")
            bargein = next(p for p in pipeline._processors if type(p).__name__ == "AcousticBargeIn")
            url = f"ws://127.0.0.1:{port}"

            async with websockets.connect(url) as ws:
                m0 = json.loads(await asyncio.wait_for(ws.recv(), timeout=3.0))
                assert m0 == {"type": "pipeline.mode", "mode": "pipecat"}

                # Turn 1 starts LocalLLM generation; 25 ms later (pre-TTS, monitor.speaking == False)
                # user resumes speaking via VADUserStartedSpeakingFrame.
                await ws.send(json.dumps({"type": "text", "text": "Explain how photosynthesis works in detail."}))
                await asyncio.sleep(0.025)
                assert bargein.monitor.speaking is False, "expected pre-TTS window before TTSStartedFrame"
                await worker.queue_frame(VADUserStartedSpeakingFrame())

                # Drain for 600 ms: zero Turn 1 TTS audio or tts.start should leak onto the wire.
                t1_audio = 0
                t1_tts_starts = 0
                t_end = time.perf_counter() + 0.6
                while time.perf_counter() < t_end:
                    try:
                        msg = await asyncio.wait_for(ws.recv(), timeout=0.05)
                        if isinstance(msg, (bytes, bytearray)):
                            t1_audio += len(msg)
                        else:
                            ev = json.loads(msg)
                            if ev.get("type") == "tts.start":
                                t1_tts_starts += 1
                    except asyncio.TimeoutError:
                        pass

                assert llm.vad_cancelled >= 1, f"expected LocalLLM vad_cancelled >= 1, got {llm.vad_cancelled}"
                assert bargein.bargeins == 0, f"AcousticBargeIn should not fire when monitor.speaking was False"
                assert t1_audio == 0, f"Turn 1 TTS audio leaked over resumed user speech: {t1_audio} B"
                assert t1_tts_starts == 0, f"Turn 1 tts.start leaked over resumed user speech: {t1_tts_starts}"

                # Turn 2 after user finishes speaking must generate and stream audio normally.
                await ws.send(json.dumps({"type": "text", "text": "Say hello."}))
                t2_audio = 0
                t_end2 = time.perf_counter() + 5.0
                while time.perf_counter() < t_end2:
                    try:
                        msg = await asyncio.wait_for(ws.recv(), timeout=0.2)
                        if isinstance(msg, (bytes, bytearray)):
                            t2_audio += len(msg)
                        else:
                            ev = json.loads(msg)
                            if ev.get("type") == "tts.end":
                                break
                    except asyncio.TimeoutError:
                        pass
                assert t2_audio > 0, "Turn 2 did not receive TTS audio after pre-TTS VAD cancel"
                assert llm.errors == 0
        finally:
            await worker.queue_frame(EndFrame())
            await asyncio.wait_for(server_task, timeout=5.0)

    asyncio.run(_run())


def test_serializer_pipeline_mode_switch_frame_and_noop():
    from pipecat.frames.frames import InterruptionFrame
    from ws_server import RawPcmSpeakSerializer

    ser = RawPcmSpeakSerializer(input_sample_rate=16000)
    current = ["pipecat"]
    ser.get_mode = lambda: current[0]

    # Same mode -> no-op (no interruption)
    assert asyncio.run(ser.deserialize(json.dumps({"type": "pipeline.mode", "mode": "pipecat"}))) is None
    # Invalid mode -> ignored
    assert asyncio.run(ser.deserialize(json.dumps({"type": "pipeline.mode", "mode": "bogus"}))) is None
    # Different valid mode -> InterruptionFrame with source="mode_switch" and mode
    frame = asyncio.run(ser.deserialize(json.dumps({"type": "pipeline.mode", "mode": "whisper_loop"})))
    assert isinstance(frame, InterruptionFrame)
    assert frame.metadata.get("source") == "mode_switch"
    assert frame.metadata.get("mode") == "whisper_loop"
    # Serializes as {"type": "interrupted", "source": "mode_switch"} without consuming bargein ids
    ser._pending_bargein_ids.append("b1")
    wire = asyncio.run(ser.serialize(frame))
    assert json.loads(wire) == {"type": "interrupted", "source": "mode_switch"}
    assert ser._pending_bargein_ids == ["b1"]
    # Rapid back-to-back switch back to pipecat before get_mode() updates must NOT be dropped as no-op
    frame_back = asyncio.run(ser.deserialize(json.dumps({"type": "pipeline.mode", "mode": "pipecat"})))
    assert isinstance(frame_back, InterruptionFrame)
    assert frame_back.metadata.get("source") == "mode_switch"
    assert frame_back.metadata.get("mode") == "pipecat"
    # Duplicate immediate pipecat after pending pipecat is still a no-op
    assert asyncio.run(ser.deserialize(json.dumps({"type": "pipeline.mode", "mode": "pipecat"}))) is None


def test_ws_live_runtime_mode_switch_cuts_tts_and_persists_on_reconnect():
    """Live loopback WS test (stub mode):
    Connect in pipecat mode -> start Turn 1 TTS -> send {"type": "pipeline.mode", "mode": "whisper_loop"}
    mid-speech -> receives {"type": "interrupted", "source": "mode_switch"} before
    {"type": "pipeline.mode", "mode": "whisper_loop"} -> same-mode switch is a no-op ->
    Turn 2 succeeds -> disconnect + reconnect receives {"type": "pipeline.mode", "mode": "whisper_loop"}."""
    import websockets
    from pipecat.frames.frames import EndFrame
    from pipecat.pipeline.runner import WorkerRunner
    from ws_server import build_ws_worker

    port = _free_port()
    observed: list[dict] = []

    async def _run():
        transport, _pipeline, worker = build_ws_worker(
            host="127.0.0.1",
            port=port,
            mode="pipecat",
            use_real_local=False,
            emit=observed.append,
        )
        ready = asyncio.Event()

        @transport.event_handler("on_websocket_ready")
        async def _on_ready(_t):
            ready.set()

        runner = WorkerRunner(handle_sigint=False)
        await runner.add_workers(worker)
        server_task = asyncio.create_task(runner.run())
        try:
            await asyncio.wait_for(ready.wait(), timeout=5.0)
            url = f"ws://127.0.0.1:{port}"
            async with websockets.connect(url) as ws1:
                m0 = json.loads(await asyncio.wait_for(ws1.recv(), timeout=3.0))
                assert m0 == {"type": "pipeline.mode", "mode": "pipecat"}

                # Trigger Turn 1 in pipecat mode and wait for stt.final
                await ws1.send(json.dumps({"type": "text", "text": "hello world"}))
                m1 = json.loads(await asyncio.wait_for(ws1.recv(), timeout=2.0))
                assert m1.get("type") == "stt.final" and m1.get("text") == "hello world"

                # Switch mode mid-speech to whisper_loop
                await ws1.send(json.dumps({"type": "pipeline.mode", "mode": "whisper_loop"}))
                seq: list[dict] = []
                for _ in range(30):
                    msg = await asyncio.wait_for(ws1.recv(), timeout=2.0)
                    if isinstance(msg, str):
                        ev = json.loads(msg)
                        if ev.get("type") in ("interrupted", "pipeline.mode"):
                            seq.append(ev)
                            if len(seq) >= 2:
                                break
                assert seq[0] == {"type": "interrupted", "source": "mode_switch"}, f"unexpected seq: {seq}"
                assert seq[1] == {"type": "pipeline.mode", "mode": "whisper_loop"}, f"unexpected seq: {seq}"

                # Same-mode switch is a no-op (no interrupted or duplicate pipeline.mode)
                await ws1.send(json.dumps({"type": "pipeline.mode", "mode": "whisper_loop"}))
                try:
                    extra = await asyncio.wait_for(ws1.recv(), timeout=0.15)
                    if isinstance(extra, str):
                        ev = json.loads(extra)
                        assert ev.get("type") not in ("interrupted", "pipeline.mode"), f"same-mode switch emitted {ev}"
                except asyncio.TimeoutError:
                    pass

                # Turn 2 after switch still processes cleanly
                await ws1.send(json.dumps({"type": "text", "text": "second turn"}))
                m2 = json.loads(await asyncio.wait_for(ws1.recv(), timeout=2.0))
                assert m2.get("type") == "stt.final" and m2.get("text") == "second turn"

            # Reconnect receives updated pipeline.mode = "whisper_loop"
            await asyncio.sleep(0.03)
            async with websockets.connect(url) as ws2:
                m_re = json.loads(await asyncio.wait_for(ws2.recv(), timeout=3.0))
                assert m_re == {"type": "pipeline.mode", "mode": "whisper_loop"}

            mode_events = [e for e in observed if e.get("type") == "pipeline.mode"]
            assert mode_events == [
                {"type": "pipeline.mode", "mode": "pipecat"},
                {"type": "pipeline.mode", "mode": "whisper_loop"},
            ]
        finally:
            await worker.queue_frame(EndFrame())
            await asyncio.wait_for(server_task, timeout=5.0)

    asyncio.run(_run())

def test_ws_live_runtime_mode_switch_mid_pre_tts_llm_cancels_and_leaks_zero_audio():
    """Live loopback WS test (stub mode):
    Connect in pipecat mode -> trigger Turn 1 stt.final -> while LLM is still generating
    (pre-TTS window, before any TTS audio or tts.start), send
    {"type": "pipeline.mode", "mode": "whisper_loop"} -> receives
    {"type": "interrupted", "source": "mode_switch"} before
    {"type": "pipeline.mode", "mode": "whisper_loop"}, 0B of Turn-1 TTS audio and 0 Turn-1
    tts.start events leak onto the wire, and Turn 2 completes cleanly in whisper_loop mode."""
    import time
    import websockets
    from pipecat.frames.frames import EndFrame, InterruptionFrame, TextFrame, TranscriptionFrame
    from pipecat.pipeline.runner import WorkerRunner
    from ws_server import build_ws_worker

    port = _free_port()
    observed: list[dict] = []
    llm_started = asyncio.Event()
    llm_cancelled = 0

    async def _run():
        nonlocal llm_cancelled
        transport, pipeline, worker = build_ws_worker(
            host="127.0.0.1",
            port=port,
            mode="pipecat",
            use_real_local=False,
            emit=observed.append,
        )
        # Delay Turn-1 LLM reply so the mode_switch deterministically lands mid-pre-TTS-LLM.
        stub_llm = next(p for p in pipeline._processors if type(p).__name__ == "StubLLM")
        orig_process = stub_llm.process_frame
        turn1_task: asyncio.Task | None = None

        async def _slow_llm(frame, direction):
            nonlocal turn1_task, llm_cancelled
            if isinstance(frame, InterruptionFrame):
                if turn1_task is not None and not turn1_task.done():
                    turn1_task.cancel()
                    llm_cancelled += 1
                await orig_process(frame, direction)
                return
            if isinstance(frame, TranscriptionFrame) and frame.text == "slow turn one":
                await stub_llm.push_frame(frame, direction)
                llm_started.set()

                async def _delayed():
                    await asyncio.sleep(0.35)
                    reply = TextFrame(text="stub reply should be cancelled")
                    reply.metadata["vs_turn_src_id"] = frame.id
                    await stub_llm.push_frame(reply, direction)

                turn1_task = asyncio.create_task(_delayed())
                return
            await orig_process(frame, direction)

        stub_llm.process_frame = _slow_llm  # type: ignore[method-assign]

        ready = asyncio.Event()

        @transport.event_handler("on_websocket_ready")
        async def _on_ready(_t):
            ready.set()

        runner = WorkerRunner(handle_sigint=False)
        await runner.add_workers(worker)
        server_task = asyncio.create_task(runner.run())
        try:
            await asyncio.wait_for(ready.wait(), timeout=5.0)
            url = f"ws://127.0.0.1:{port}"
            async with websockets.connect(url) as ws:
                m0 = json.loads(await asyncio.wait_for(ws.recv(), timeout=3.0))
                assert m0 == {"type": "pipeline.mode", "mode": "pipecat"}

                # Turn 1: wait for stt.final and confirm LLM is in-flight in pre-TTS window
                await ws.send(json.dumps({"type": "text", "text": "slow turn one"}))
                m1 = json.loads(await asyncio.wait_for(ws.recv(), timeout=2.0))
                assert m1.get("type") == "stt.final" and m1.get("text") == "slow turn one"
                await asyncio.wait_for(llm_started.wait(), timeout=2.0)

                # Switch mode mid-pre-TTS-LLM
                await ws.send(json.dumps({"type": "pipeline.mode", "mode": "whisper_loop"}))
                seq: list[dict] = []
                t1_audio_bytes = 0
                t1_tts_starts = 0
                deadline = time.monotonic() + 2.0
                while time.monotonic() < deadline and len(seq) < 2:
                    msg = await asyncio.wait_for(ws.recv(), timeout=1.5)
                    if isinstance(msg, (bytes, bytearray)):
                        t1_audio_bytes += len(msg)
                    else:
                        ev = json.loads(msg)
                        if ev.get("type") == "tts.start":
                            t1_tts_starts += 1
                        elif ev.get("type") in ("interrupted", "pipeline.mode"):
                            seq.append(ev)

                assert seq == [
                    {"type": "interrupted", "source": "mode_switch"},
                    {"type": "pipeline.mode", "mode": "whisper_loop"},
                ], f"unexpected seq: {seq}"

                # Drain past the original 0.35s delayed LLM window: zero Turn-1 audio/tts.start
                drain_end = time.monotonic() + 0.45
                while time.monotonic() < drain_end:
                    try:
                        msg = await asyncio.wait_for(ws.recv(), timeout=max(0.02, drain_end - time.monotonic()))
                        if isinstance(msg, (bytes, bytearray)):
                            t1_audio_bytes += len(msg)
                        else:
                            ev = json.loads(msg)
                            if ev.get("type") == "tts.start":
                                t1_tts_starts += 1
                    except asyncio.TimeoutError:
                        break

                assert llm_cancelled >= 1
                assert t1_audio_bytes == 0, f"leaked {t1_audio_bytes}B of Turn-1 audio"
                assert t1_tts_starts == 0, f"leaked {t1_tts_starts} Turn-1 tts.start events"

                # Turn 2 in whisper_loop mode succeeds cleanly
                await ws.send(json.dumps({"type": "text", "text": "clean turn two"}))
                m2 = json.loads(await asyncio.wait_for(ws.recv(), timeout=2.0))
                assert m2.get("type") == "stt.final" and m2.get("text") == "clean turn two"
        finally:
            await worker.queue_frame(EndFrame())
            await asyncio.wait_for(server_task, timeout=5.0)

    asyncio.run(_run())


def test_ws_live_runtime_mode_switch_xai_realtime_roundtrip_and_reconnect():
    """Verify full 3-mode Speak State parity (pipecat -> xai_realtime -> reconnect ->
    whisper_loop -> pipecat) over a live loopback WebSocket:
      1. Turn 1 triggers in pipecat mode -> switch mid-speech to xai_realtime ->
         receives {"type": "interrupted", "source": "mode_switch"} before
         {"type": "pipeline.mode", "mode": "xai_realtime"}.
      2. Client disconnects and reconnects -> receives persisted
         {"type": "pipeline.mode", "mode": "xai_realtime"} with 0B stale audio.
      3. Client switches xai_realtime -> whisper_loop -> pipecat and completes Turn 2
         with clean stt.final.
    """
    import time
    import websockets
    from pipecat.frames.frames import EndFrame
    from pipecat.pipeline.runner import WorkerRunner
    from ws_server import build_ws_worker

    port = _free_port()
    observed: list[dict] = []

    async def _run():
        transport, _pipeline, worker = build_ws_worker(
            host="127.0.0.1",
            port=port,
            mode="pipecat",
            audio_in_sample_rate=16000,
            audio_out_sample_rate=16000,
            pipeline_sample_rate=16000,
            use_real_local=False,
            emit=observed.append,
            forward_speak_events=True,
        )
        ready = asyncio.Event()

        @transport.event_handler("on_websocket_ready")
        async def _on_ready(_t):
            ready.set()

        runner = WorkerRunner(handle_sigint=False)
        await runner.add_workers(worker)
        server_task = asyncio.create_task(runner.run())

        try:
            await asyncio.wait_for(ready.wait(), timeout=5.0)
            uri = f"ws://127.0.0.1:{port}"

            # Session 1: pipecat -> switch to xai_realtime
            async with websockets.connect(uri, max_size=None) as ws:
                m0 = json.loads(await asyncio.wait_for(ws.recv(), timeout=2.0))
                assert m0 == {"type": "pipeline.mode", "mode": "pipecat"}

                await ws.send(json.dumps({"type": "text", "text": "turn one pipecat"}))
                m1 = json.loads(await asyncio.wait_for(ws.recv(), timeout=2.0))
                assert m1.get("type") == "stt.final" and m1.get("text") == "turn one pipecat"

                await ws.send(json.dumps({"type": "pipeline.mode", "mode": "xai_realtime"}))
                seq: list[dict] = []
                deadline = time.monotonic() + 2.0
                while time.monotonic() < deadline and len(seq) < 2:
                    msg = await asyncio.wait_for(ws.recv(), timeout=1.5)
                    if isinstance(msg, str):
                        ev = json.loads(msg)
                        if ev.get("type") in ("interrupted", "pipeline.mode"):
                            seq.append(ev)

                assert seq == [
                    {"type": "interrupted", "source": "mode_switch"},
                    {"type": "pipeline.mode", "mode": "xai_realtime"},
                ], f"unexpected seq: {seq}"

            await asyncio.sleep(0.05)

            # Session 2: reconnect re-announces xai_realtime, 0B stale audio, then
            # switches xai_realtime -> whisper_loop -> pipecat and completes Turn 2.
            async with websockets.connect(uri, max_size=None) as ws:
                m_re = json.loads(await asyncio.wait_for(ws.recv(), timeout=2.0))
                assert m_re == {"type": "pipeline.mode", "mode": "xai_realtime"}

                stale_bytes = 0
                drain_end = time.monotonic() + 0.12
                while time.monotonic() < drain_end:
                    try:
                        msg = await asyncio.wait_for(
                            ws.recv(), timeout=max(0.02, drain_end - time.monotonic())
                        )
                        if isinstance(msg, (bytes, bytearray)):
                            stale_bytes += len(msg)
                    except asyncio.TimeoutError:
                        break
                assert stale_bytes == 0, f"leaked {stale_bytes}B stale audio on reconnect"

                for next_mode in ("whisper_loop", "pipecat"):
                    await ws.send(json.dumps({"type": "pipeline.mode", "mode": next_mode}))
                    got_mode = None
                    deadline = time.monotonic() + 2.0
                    while time.monotonic() < deadline and got_mode is None:
                        msg = await asyncio.wait_for(ws.recv(), timeout=1.5)
                        if isinstance(msg, str):
                            ev = json.loads(msg)
                            if ev.get("type") == "pipeline.mode":
                                got_mode = ev
                    assert got_mode == {"type": "pipeline.mode", "mode": next_mode}

                await ws.send(json.dumps({"type": "text", "text": "turn two after xai roundtrip"}))
                saw_t2_stt = False
                deadline = time.monotonic() + 2.5
                while time.monotonic() < deadline and not saw_t2_stt:
                    msg = await asyncio.wait_for(ws.recv(), timeout=1.5)
                    if isinstance(msg, str):
                        ev = json.loads(msg)
                        if ev.get("type") == "stt.final" and ev.get("text") == "turn two after xai roundtrip":
                            saw_t2_stt = True
                assert saw_t2_stt

            mode_events = [e for e in observed if e.get("type") == "pipeline.mode"]
            assert mode_events == [
                {"type": "pipeline.mode", "mode": "pipecat"},
                {"type": "pipeline.mode", "mode": "xai_realtime"},
                {"type": "pipeline.mode", "mode": "whisper_loop"},
                {"type": "pipeline.mode", "mode": "pipecat"},
            ]
        finally:
            await worker.queue_frame(EndFrame())
            await asyncio.wait_for(server_task, timeout=5.0)

    asyncio.run(_run())


def test_run_ws_server_preloads_and_warms_real_local_before_runner_starts(monkeypatch):
    """Verify run_ws_server(..., use_real_local=True) preloads and warms local models
    before constructing/running the WebSocket worker, and skips preload when disabled."""
    import ws_server

    order: list[tuple] = []

    def _fake_preload(*, parallel: bool = True, warmup: bool = True):
        order.append(("preload", parallel, warmup))
        return {"parallel": parallel, "warmup": warmup, "load_ms": {}, "warmup_ms": {}, "errors": {}, "wall_ms": 0.1}

    def _fake_build_ws_worker(**kwargs):
        order.append(("build", kwargs["use_real_local"]))
        return (None, None, "dummy-worker")

    class _FakeRunner:
        def __init__(self, handle_sigint: bool = True, handle_sigterm: bool = False):
            self.handle_sigint = handle_sigint
            self.handle_sigterm = handle_sigterm

        async def add_workers(self, worker):
            order.append(("add_workers", worker))

        async def run(self):
            order.append(("run",))

    monkeypatch.setattr(ws_server, "preload_ws_local_models", _fake_preload)
    monkeypatch.setattr(ws_server, "build_ws_worker", _fake_build_ws_worker)
    monkeypatch.setattr(ws_server, "WorkerRunner", _FakeRunner)

    # 1) Real-local with defaults: preload(parallel=True, warmup=True) runs before build/run
    asyncio.run(ws_server.run_ws_server(use_real_local=True, handle_sigint=False))
    assert order == [
        ("preload", True, True),
        ("build", True),
        ("add_workers", "dummy-worker"),
        ("run",),
    ], f"unexpected call order: {order}"

    # 2) Real-local with preload=False: skips preload
    order.clear()
    asyncio.run(ws_server.run_ws_server(use_real_local=True, preload=False, handle_sigint=False))
    assert order == [
        ("build", True),
        ("add_workers", "dummy-worker"),
        ("run",),
    ], f"preload should be skipped when preload=False: {order}"

    # 3) Stub mode (use_real_local=False): skips preload even when preload=True
    order.clear()
    asyncio.run(ws_server.run_ws_server(use_real_local=False, preload=True, handle_sigint=False))
    assert order == [
        ("build", False),
        ("add_workers", "dummy-worker"),
        ("run",),
    ], f"preload should be skipped in stub mode: {order}"


def test_ws_server_cli_forwards_preload_and_warmup_flags(monkeypatch):
    """Verify ws_server.main() forwards --no-preload and --no-warmup to run_ws_server."""
    import ws_server

    captured: list[dict] = []

    async def _fake_run(**kwargs):
        captured.append(kwargs)

    monkeypatch.setattr(ws_server, "run_ws_server", _fake_run)

    assert ws_server.main(["--real-local"]) == 0
    assert captured[-1]["use_real_local"] is True
    assert captured[-1]["preload"] is True
    assert captured[-1]["warmup"] is True

    assert ws_server.main(["--real-local", "--no-warmup"]) == 0
    assert captured[-1]["preload"] is True
    assert captured[-1]["warmup"] is False

    assert ws_server.main(["--real-local", "--no-preload"]) == 0
    assert captured[-1]["preload"] is False
    assert captured[-1]["warmup"] is True


def test_ws_server_cli_dry_construct_and_main(capsys):
    """Regression test: ws_server.py CLI must handle --dry-construct and __main__ entrypoint."""
    import subprocess
    import ws_server

    rc = ws_server.main(["--dry-construct"])
    assert rc == 0
    out = json.loads(capsys.readouterr().out)
    assert out["ok"] is True
    assert out["mode"] == "pipecat"

    rc2 = ws_server.main([
        "--dry-construct",
        "--mode",
        "whisper_loop",
        "--wire-sample-rate",
        "8000",
        "--hands-free",
    ])
    assert rc2 == 0
    out2 = json.loads(capsys.readouterr().out)
    assert out2["ok"] is True
    assert out2["mode"] == "whisper_loop"
    assert out2["hands_free"] is True
    assert out2["wire_sample_rate"] == 8000

    # Verify __main__ entrypoint actually runs when invoked as a script (regression for c618e28)
    proc = subprocess.run(
        [sys.executable, str(Path(__file__).with_name("ws_server.py")), "--dry-construct"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    assert proc.stdout.strip(), "ws_server.py --dry-construct produced no output (missing __main__ guard?)"
    sub_out = json.loads(proc.stdout)
    assert sub_out["ok"] is True
    assert sub_out["mode"] == "pipecat"

    help_proc = subprocess.run(
        [sys.executable, str(Path(__file__).with_name("ws_server.py")), "--help"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert help_proc.returncode == 0, help_proc.stderr
    assert "Voice Stream Pipecat WebSocket audio server" in help_proc.stdout


def test_ws_server_cli_subprocess_e2e_audio_and_bargein():
    """Real subprocess CLI smoke test: launch ws_server.py (stub mode) on an ephemeral
    127.0.0.1 port, connect a raw-PCM WebSocket client, verify the pipeline.mode handshake,
    stream PCM16 input, drive a turn + barge-in over the live CLI server, then verify clean
    shutdown on SIGINT and on SIGTERM (exit 0 via WorkerRunner signal handling)."""
    import math
    import signal
    import struct
    import subprocess
    import time

    server_script = str(Path(__file__).with_name("ws_server.py"))
    pcm_frame = b"".join(
        struct.pack("<h", int(6000 * math.sin(2 * math.pi * 440 * n / 16000))) for n in range(320)
    )  # 20 ms of 440 Hz tone, PCM16 mono @ 16 kHz

    async def _drain(ws, seconds: float) -> tuple[int, list[dict]]:
        audio_bytes = 0
        events: list[dict] = []
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            try:
                msg = await asyncio.wait_for(ws.recv(), timeout=0.2)
            except asyncio.TimeoutError:
                continue
            if isinstance(msg, bytes):
                audio_bytes += len(msg)
            else:
                events.append(json.loads(msg))
        return audio_bytes, events

    async def _client_session(port: int, proc: subprocess.Popen) -> dict:
        ws = None
        connect_deadline = time.monotonic() + 20.0
        while ws is None:
            assert proc.poll() is None, f"ws_server.py exited early with rc={proc.returncode}"
            try:
                ws = await websockets.connect(f"ws://127.0.0.1:{port}", max_size=None)
            except OSError:
                if time.monotonic() > connect_deadline:
                    raise
                await asyncio.sleep(0.05)
        async with ws:
            first = await asyncio.wait_for(ws.recv(), timeout=5.0)
            assert isinstance(first, str), f"expected pipeline.mode JSON handshake, got {type(first)}"
            assert json.loads(first) == {"type": "pipeline.mode", "mode": "pipecat"}

            # Stream 1 s of raw PCM16 input frames (stub mode has no STT, so no reply audio).
            for _ in range(50):
                await ws.send(pcm_frame)
                await asyncio.sleep(0.005)
            pcm_reply_bytes, pcm_events = await _drain(ws, 0.5)

            # Drive a stub turn, then barge in with a correlation id.
            await ws.send(json.dumps({"type": "text", "text": "cli subprocess hello"}))
            _turn_bytes, turn_events = await _drain(ws, 0.6)
            await ws.send(json.dumps({"type": "bargein", "id": "cli-e2e-bi-1"}))
            bi_deadline = time.monotonic() + 5.0
            bargein_events: list[dict] = []
            while time.monotonic() < bi_deadline:
                msg = await asyncio.wait_for(ws.recv(), timeout=2.0)
                if isinstance(msg, str):
                    ev = json.loads(msg)
                    bargein_events.append(ev)
                    if ev.get("type") == "interrupted":
                        break
            assert any(
                e.get("type") == "stt.final" and "cli subprocess hello" in str(e.get("text", ""))
                for e in turn_events
            ), f"missing stt.final for CLI turn: {turn_events}"
            assert {"type": "interrupted", "id": "cli-e2e-bi-1"} in bargein_events, (
                f"missing interrupted ack with id cli-e2e-bi-1: {bargein_events}"
            )

            # Turn 2 after barge-in on the same live connection.
            await ws.send(json.dumps({"type": "text", "text": "cli subprocess turn two"}))
            _t2_bytes, t2_events = await _drain(ws, 0.6)
            assert any(
                e.get("type") == "stt.final" and "turn two" in str(e.get("text", ""))
                for e in t2_events
            ), f"missing Turn-2 stt.final after barge-in: {t2_events}"
        return {
            "pcm_reply_bytes": pcm_reply_bytes,
            "pcm_events": pcm_events,
        }

    results: dict[str, dict] = {}
    for sig in (signal.SIGINT, signal.SIGTERM):
        port = _free_port()
        proc = subprocess.Popen(
            [sys.executable, server_script, "--host", "127.0.0.1", "--port", str(port), "--mode", "pipecat"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        try:
            info = asyncio.run(_client_session(port, proc))
            t_sig = time.monotonic()
            proc.send_signal(sig)
            try:
                rc = proc.wait(timeout=10.0)
            except subprocess.TimeoutExpired:
                raise AssertionError(f"ws_server.py did not exit within 10 s of {sig.name}")
            shutdown_ms = (time.monotonic() - t_sig) * 1000.0
            _out, err = proc.communicate(timeout=5.0)
            assert rc == 0, f"ws_server.py exited rc={rc} after {sig.name}; stderr tail: {err[-1500:]}"
            assert "Traceback" not in err, f"traceback on {sig.name} shutdown: {err[-1500:]}"
            info.update({"rc": rc, "shutdown_ms": round(shutdown_ms, 1)})
            results[sig.name] = info
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5.0)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=5.0)
            for stream in (proc.stdout, proc.stderr):
                if stream is not None:
                    stream.close()

    assert set(results) == {"SIGINT", "SIGTERM"}
    print(f"cli_subprocess_e2e results: {results}")


def test_ws_server_cli_subprocess_real_local_speech_and_bargein():
    """Real subprocess CLI --real-local e2e smoke test: launch ws_server.py --real-local
    (default startup preload+warmup) on an ephemeral 127.0.0.1 port, stream real recorded
    human speech (fixtures/audio/probe_clip_24k.pcm resampled to 16 kHz PCM16), verify
    FasterWhisper STT + LocalLLM + Piper TTS PCM16 audio return, verify JSON barge-in
    cancels live Piper TTS audio mid-reply with correlation id, verify Turn-2 recovery
    with fresh Piper TTS audio, and verify clean SIGTERM shutdown (exit 0)."""
    import os
    import signal
    import subprocess
    import time

    from ws_server import RESAMPLER_BACKEND, resample_pcm16_mono

    repo_root = Path(__file__).resolve().parents[2]
    server_script = str(Path(__file__).with_name("ws_server.py"))
    fixture_path = repo_root / "fixtures" / "audio" / "probe_clip_24k.pcm"
    raw_24k = fixture_path.read_bytes()
    speech_16k = resample_pcm16_mono(raw_24k, 24000, 16000)
    # First 2.5 s of JFK speech + 0.9 s trailing silence for Silero VAD end-of-speech
    speech_part = speech_16k[: int(16000 * 2.5) * 2]
    silence_part = b"\x00\x00" * int(16000 * 0.9)

    port = _free_port()
    env = os.environ.copy()
    env.update(
        {
            "VS_VAD": "silero",
            "VS_WHISPER_STT": "faster",
            "VS_WHISPER_LLM": "llama",
            "VS_WHISPER_TTS": "piper",
            "VS_ECHO_GUARD": "off",
        }
    )

    t_launch = time.monotonic()
    proc = subprocess.Popen(
        [
            sys.executable,
            server_script,
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--mode",
            "pipecat",
            "--real-local",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )

    async def _client_session() -> dict:
        ws = None
        connect_deadline = time.monotonic() + 60.0
        while ws is None:
            assert proc.poll() is None, f"ws_server.py --real-local exited early rc={proc.returncode}"
            try:
                ws = await websockets.connect(f"ws://127.0.0.1:{port}", max_size=None)
            except OSError:
                if time.monotonic() > connect_deadline:
                    raise
                await asyncio.sleep(0.1)
        ready_ms = (time.monotonic() - t_launch) * 1000.0

        async with ws:
            first = await asyncio.wait_for(ws.recv(), timeout=5.0)
            assert isinstance(first, str), f"expected pipeline.mode JSON handshake, got {type(first)}"
            assert json.loads(first) == {"type": "pipeline.mode", "mode": "pipecat"}

            # Turn 1: stream real recorded human speech PCM16 at real-time 20 ms cadence
            # while receiving concurrently so voice-to-voice timestamps are measured live.
            turn1_events: list[dict] = []
            turn1_audio_bytes = 0
            t_first_audio: float | None = None
            t_stt_final: float | None = None
            t_speech_end: float | None = None

            async def _recv_turn1():
                nonlocal turn1_audio_bytes, t_first_audio, t_stt_final
                deadline = time.monotonic() + 25.0
                quiet_after_audio_deadline: float | None = None
                while time.monotonic() < deadline:
                    timeout = 0.25 if quiet_after_audio_deadline is not None else 0.5
                    try:
                        msg = await asyncio.wait_for(ws.recv(), timeout=timeout)
                    except asyncio.TimeoutError:
                        if quiet_after_audio_deadline is not None and time.monotonic() >= quiet_after_audio_deadline:
                            break
                        continue
                    if isinstance(msg, bytes):
                        if t_first_audio is None:
                            t_first_audio = time.monotonic()
                        turn1_audio_bytes += len(msg)
                        quiet_after_audio_deadline = time.monotonic() + 0.5
                    else:
                        ev = json.loads(msg)
                        turn1_events.append(ev)
                        if ev.get("type") == "stt.final" and t_stt_final is None:
                            t_stt_final = time.monotonic()

            recv_task = asyncio.create_task(_recv_turn1())
            for i in range(0, len(speech_part), 640):
                await ws.send(speech_part[i : i + 640])
                await asyncio.sleep(0.020)
            t_speech_end = time.monotonic()
            for i in range(0, len(silence_part), 640):
                await ws.send(silence_part[i : i + 640])
                await asyncio.sleep(0.020)
            await recv_task

            stt_finals = [e.get("text", "") for e in turn1_events if e.get("type") == "stt.final"]
            assert stt_finals and any(str(t).strip() for t in stt_finals), (
                f"expected non-empty stt.final from real speech, got {turn1_events}"
            )
            assert turn1_audio_bytes > 3200, (
                f"expected real Piper TTS PCM audio (>3200 B) for Turn 1, got {turn1_audio_bytes} B; events={turn1_events}"
            )
            assert t_first_audio is not None and t_speech_end is not None
            stt_to_first_audio_ms = (
                round((t_first_audio - t_stt_final) * 1000.0, 1) if t_stt_final is not None else None
            )
            speech_end_to_first_audio_ms = round((t_first_audio - t_speech_end) * 1000.0, 1)

            # Turn 2: trigger a longer reply and barge in right after first TTS audio chunk arrives
            await ws.send(json.dumps({"type": "text", "text": "Count slowly from one to fifteen in words."}))
            pre_bi_audio_bytes = 0
            bi_deadline = time.monotonic() + 20.0
            while time.monotonic() < bi_deadline:
                msg = await asyncio.wait_for(ws.recv(), timeout=5.0)
                if isinstance(msg, bytes):
                    pre_bi_audio_bytes += len(msg)
                    break

            assert pre_bi_audio_bytes > 0, "expected Piper TTS audio before sending barge-in"
            t_bi = time.monotonic()
            await ws.send(json.dumps({"type": "bargein", "id": "cli-real-bi-1"}))

            bargein_ack_ms: float | None = None
            post_bi_audio_before_ack = 0
            ack_deadline = time.monotonic() + 5.0
            while time.monotonic() < ack_deadline:
                msg = await asyncio.wait_for(ws.recv(), timeout=2.0)
                if isinstance(msg, bytes):
                    post_bi_audio_before_ack += len(msg)
                else:
                    ev = json.loads(msg)
                    if ev == {"type": "interrupted", "id": "cli-real-bi-1"}:
                        bargein_ack_ms = round((time.monotonic() - t_bi) * 1000.0, 1)
                        break

            assert bargein_ack_ms is not None, "missing interrupted ack with id cli-real-bi-1"

            # Drain briefly to ensure TTS audio stopped after barge-in ack
            post_ack_audio = 0
            drain_until = time.monotonic() + 0.4
            while time.monotonic() < drain_until:
                try:
                    msg = await asyncio.wait_for(ws.recv(), timeout=0.1)
                except asyncio.TimeoutError:
                    continue
                if isinstance(msg, bytes):
                    post_ack_audio += len(msg)
            # Allow at most one in-flight transport frame already queued before cancellation
            assert post_ack_audio <= 4096, f"TTS audio did not stop after barge-in ack: {post_ack_audio} B"

            # Turn 3: verify clean recovery on the same live connection with fresh Piper TTS audio
            await ws.send(json.dumps({"type": "text", "text": "Say hello."}))
            t3_audio_bytes = 0
            t3_events: list[dict] = []
            t3_deadline = time.monotonic() + 15.0
            t3_quiet: float | None = None
            while time.monotonic() < t3_deadline:
                try:
                    msg = await asyncio.wait_for(ws.recv(), timeout=0.25)
                except asyncio.TimeoutError:
                    if t3_quiet is not None and time.monotonic() >= t3_quiet:
                        break
                    continue
                if isinstance(msg, bytes):
                    t3_audio_bytes += len(msg)
                    t3_quiet = time.monotonic() + 0.4
                else:
                    t3_events.append(json.loads(msg))

            assert t3_audio_bytes > 1600, (
                f"expected fresh Piper TTS audio after barge-in recovery, got {t3_audio_bytes} B; events={t3_events}"
            )

        return {
            "ready_ms": round(ready_ms, 1),
            "turn1_transcript": stt_finals[0],
            "turn1_audio_bytes": turn1_audio_bytes,
            "stt_to_first_audio_ms": stt_to_first_audio_ms,
            "speech_end_to_first_audio_ms": speech_end_to_first_audio_ms,
            "pre_bi_audio_bytes": pre_bi_audio_bytes,
            "bargein_ack_ms": bargein_ack_ms,
            "post_bi_audio_before_ack": post_bi_audio_before_ack,
            "post_ack_audio": post_ack_audio,
            "turn3_audio_bytes": t3_audio_bytes,
        }

    try:
        metrics = asyncio.run(_client_session())
        t_sig = time.monotonic()
        proc.send_signal(signal.SIGTERM)
        try:
            rc = proc.wait(timeout=15.0)
        except subprocess.TimeoutExpired:
            raise AssertionError("ws_server.py --real-local did not exit within 15 s of SIGTERM")
        shutdown_ms = round((time.monotonic() - t_sig) * 1000.0, 1)
        _out, err = proc.communicate(timeout=5.0)
        assert rc == 0, f"ws_server.py --real-local exited rc={rc} after SIGTERM; stderr tail: {err[-1500:]}"
        assert "Traceback" not in err, f"traceback on SIGTERM shutdown: {err[-1500:]}"
        metrics["sigterm_rc"] = rc
        metrics["sigterm_shutdown_ms"] = shutdown_ms
        print(f"cli_subprocess_real_local_e2e metrics: {metrics}")
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5.0)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5.0)
        for stream in (proc.stdout, proc.stderr):
            if stream is not None:
                stream.close()


def test_ws_server_cli_subprocess_real_local_hands_free_acoustic_bargein():
    """Real subprocess CLI --real-local --hands-free acoustic barge-in e2e smoke test:
    launch ws_server.py --real-local --hands-free (applying verified MDF EchoCancelIn
    defaults with zero VS_ECHO_* env overrides), trigger a long Turn-1 Piper TTS reply,
    feed 400 ms of pure delayed+attenuated acoustic echo (verifying 0 false-positive
    barge-ins), then mix real recorded human speech (fixtures/audio/probe_clip_24k.pcm)
    over the live echo and verify:
      - acoustic barge-in fires ({"type": "interrupted", "source": "acoustic"}) with NO
        JSON bargein message sent,
      - Turn-1 TTS audio halts cleanly after acoustic interruption,
      - human barge-in speech is transcribed via FasterWhisper (stt.final) and produces
        fresh Turn-2 Piper TTS PCM16 audio,
      - clean SIGTERM shutdown (exit 0, no traceback)."""
    import collections
    import os
    import signal
    import subprocess
    import time
    import numpy as np

    from ws_server import resample_pcm16_mono

    repo_root = Path(__file__).resolve().parents[2]
    server_script = str(Path(__file__).with_name("ws_server.py"))
    fixture_path = repo_root / "fixtures" / "audio" / "probe_clip_24k.pcm"
    raw_24k = fixture_path.read_bytes()
    speech_16k_bytes = resample_pcm16_mono(raw_24k, 24000, 16000)
    # 2.2 s of JFK speech + 0.9 s trailing silence for Silero VAD end-of-speech
    speech_16k = np.frombuffer(speech_16k_bytes[: int(16000 * 2.2) * 2], dtype=np.int16).astype(np.float32)
    bargein_clip = np.concatenate([speech_16k, np.zeros(int(16000 * 0.9), dtype=np.float32)])

    sr = 16000
    chunk_ms = 20
    chunk_samples = sr * chunk_ms // 1000  # 320 samples (640 bytes)
    echo_delay_ms = 40
    echo_gain = 0.35
    bargein_after_ms = 400.0
    delay_samples = sr * echo_delay_ms // 1000

    port = _free_port()
    env = {k: v for k, v in os.environ.items() if not k.startswith("VS_ECHO_")}
    env.update(
        {
            "VS_VAD": "silero",
            "VS_WHISPER_STT": "faster",
            "VS_WHISPER_LLM": "llama",
            "VS_WHISPER_TTS": "piper",
        }
    )

    t_launch = time.monotonic()
    proc = subprocess.Popen(
        [
            sys.executable,
            server_script,
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--mode",
            "pipecat",
            "--real-local",
            "--hands-free",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )

    async def _client_session() -> dict:
        ws = None
        connect_deadline = time.monotonic() + 60.0
        while ws is None:
            assert proc.poll() is None, f"ws_server.py --real-local --hands-free exited early rc={proc.returncode}"
            try:
                ws = await websockets.connect(f"ws://127.0.0.1:{port}", max_size=None)
            except OSError:
                if time.monotonic() > connect_deadline:
                    raise
                await asyncio.sleep(0.1)
        ready_ms = (time.monotonic() - t_launch) * 1000.0

        t1_first_audio_t: float | None = None
        t2_speech_start_t: float | None = None
        acoustic_inter_t: float | None = None
        false_positive_before_speech = 0
        acoustic_inter_count = 0
        speaker_muted = False

        t1_audio_bytes = 0
        t1_bleed_after_ack = 0

        t2_stt_final_t: float | None = None
        t2_stt_text: str | None = None
        t2_first_audio_t: float | None = None
        t2_audio_bytes = 0
        in_turn2_phase = False
        t2_done = asyncio.Event()

        echo_buf = collections.deque([0.0] * delay_samples)
        echo_pending = collections.deque()

        async with ws:
            first = await asyncio.wait_for(ws.recv(), timeout=5.0)
            assert isinstance(first, str), f"expected pipeline.mode JSON handshake, got {type(first)}"
            assert json.loads(first) == {"type": "pipeline.mode", "mode": "pipecat"}

            async def _receiver():
                nonlocal t1_first_audio_t, acoustic_inter_t, acoustic_inter_count
                nonlocal false_positive_before_speech, speaker_muted
                nonlocal t1_audio_bytes, t1_bleed_after_ack
                nonlocal t2_stt_final_t, t2_stt_text, t2_first_audio_t, t2_audio_bytes
                nonlocal in_turn2_phase
                try:
                    async for msg in ws:
                        now = time.perf_counter()
                        if isinstance(msg, bytes):
                            if not in_turn2_phase:
                                if not speaker_muted:
                                    samples = np.frombuffer(msg, dtype=np.int16).astype(np.float32)
                                    echo_pending.extend(samples.tolist())
                                if t1_first_audio_t is None:
                                    t1_first_audio_t = now
                                if acoustic_inter_t is not None:
                                    t1_bleed_after_ack += len(msg)
                                else:
                                    t1_audio_bytes += len(msg)
                            else:
                                if t2_stt_final_t is not None:
                                    if t2_first_audio_t is None:
                                        t2_first_audio_t = now
                                    t2_audio_bytes += len(msg)
                        else:
                            data = json.loads(msg)
                            mtype = data.get("type")
                            if mtype == "interrupted" and data.get("source") == "acoustic":
                                acoustic_inter_count += 1
                                if t2_speech_start_t is None:
                                    false_positive_before_speech += 1
                                if acoustic_inter_t is None:
                                    acoustic_inter_t = now
                                    speaker_muted = True
                                    echo_pending.clear()
                            elif mtype == "stt.final":
                                if acoustic_inter_t is not None and t2_stt_final_t is None:
                                    t2_stt_final_t = now
                                    t2_stt_text = data.get("text")
                                    in_turn2_phase = True
                            elif mtype == "tts.end" and in_turn2_phase and t2_audio_bytes > 0:
                                t2_done.set()
                except websockets.ConnectionClosed:
                    pass

            recv_task = asyncio.create_task(_receiver())
            try:
                # Turn 1: trigger a long Piper TTS reply
                await ws.send(json.dumps({"type": "text", "text": "Count slowly from one to fifteen in words."}))

                # Wait for first Turn-1 TTS audio frame
                wait_t1 = time.perf_counter() + 20.0
                while t1_first_audio_t is None and time.perf_counter() < wait_t1:
                    await asyncio.sleep(0.01)
                assert t1_first_audio_t is not None, "expected Turn-1 Piper TTS audio"

                # Full-duplex 20 ms echo + acoustic barge-in loop
                t_base = time.perf_counter()
                tick = 0
                c2_pos = 0
                c2_active = False

                while True:
                    now = time.perf_counter()
                    if (
                        not c2_active
                        and (now - t1_first_audio_t) * 1000.0 >= bargein_after_ms
                    ):
                        c2_active = True
                        t2_speech_start_t = now

                    # Pull 20 ms of speaker echo through the acoustic delay line
                    echo_chunk = np.zeros(chunk_samples, dtype=np.float32)
                    for i in range(chunk_samples):
                        spk = echo_pending.popleft() if echo_pending else 0.0
                        echo_buf.append(spk)
                        echo_chunk[i] = echo_buf.popleft() * echo_gain

                    if c2_active and c2_pos < len(bargein_clip):
                        end = min(c2_pos + chunk_samples, len(bargein_clip))
                        seg = bargein_clip[c2_pos:end]
                        c2_pos = end
                        if len(seg) < chunk_samples:
                            seg = np.pad(seg, (0, chunk_samples - len(seg)))
                        mic = np.clip(seg + echo_chunk, -32768.0, 32767.0).astype(np.int16)
                    else:
                        mic = np.clip(echo_chunk, -32768.0, 32767.0).astype(np.int16)

                    await ws.send(mic.tobytes())
                    tick += 1
                    target = t_base + tick * (chunk_ms / 1000.0)
                    sleep_s = target - time.perf_counter()
                    if sleep_s > 0:
                        await asyncio.sleep(sleep_s)

                    if c2_active and c2_pos >= len(bargein_clip):
                        try:
                            await asyncio.wait_for(t2_done.wait(), timeout=15.0)
                        except asyncio.TimeoutError:
                            pass
                        await asyncio.sleep(0.25)
                        break
                    if tick * chunk_ms >= 15000:
                        break
            finally:
                recv_task.cancel()
                try:
                    await recv_task
                except asyncio.CancelledError:
                    pass

        assert false_positive_before_speech == 0, (
            f"false-positive acoustic barge-in during echo-only window: {false_positive_before_speech}"
        )
        assert acoustic_inter_t is not None and t2_speech_start_t is not None, (
            f"expected acoustic barge-in during Turn-1 TTS; t1_audio_bytes={t1_audio_bytes}"
        )
        assert t1_bleed_after_ack <= 4096, (
            f"Turn-1 TTS audio bled past acoustic barge-in ack: {t1_bleed_after_ack} B"
        )
        assert t2_stt_text and t2_stt_text.strip(), f"expected Turn-2 stt.final transcript, got {t2_stt_text!r}"
        assert t2_audio_bytes > 1600, f"expected Turn-2 Piper TTS PCM audio, got {t2_audio_bytes} B"

        detect_ms = round((acoustic_inter_t - t2_speech_start_t) * 1000.0, 1)
        t2_stt_to_first_audio_ms = (
            round((t2_first_audio_t - t2_stt_final_t) * 1000.0, 1)
            if (t2_first_audio_t is not None and t2_stt_final_t is not None)
            else None
        )

        return {
            "ready_ms": round(ready_ms, 1),
            "t1_audio_bytes": t1_audio_bytes,
            "false_positive_before_speech": false_positive_before_speech,
            "acoustic_inter_count": acoustic_inter_count,
            "acoustic_detect_ms": detect_ms,
            "t1_bleed_after_ack": t1_bleed_after_ack,
            "t2_transcript": t2_stt_text,
            "t2_stt_to_first_audio_ms": t2_stt_to_first_audio_ms,
            "t2_audio_bytes": t2_audio_bytes,
        }

    try:
        metrics = asyncio.run(_client_session())
        t_sig = time.monotonic()
        proc.send_signal(signal.SIGTERM)
        try:
            rc = proc.wait(timeout=15.0)
        except subprocess.TimeoutExpired:
            raise AssertionError("ws_server.py --real-local --hands-free did not exit within 15 s of SIGTERM")
        shutdown_ms = round((time.monotonic() - t_sig) * 1000.0, 1)
        _out, err = proc.communicate(timeout=5.0)
        assert rc == 0, f"ws_server.py --real-local --hands-free exited rc={rc}; stderr tail: {err[-1500:]}"
        assert "Traceback" not in err, f"traceback on SIGTERM shutdown: {err[-1500:]}"
        metrics["sigterm_rc"] = rc
        metrics["sigterm_shutdown_ms"] = shutdown_ms
        print(f"cli_subprocess_real_local_hands_free_e2e metrics: {metrics}")
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5.0)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5.0)
        for stream in (proc.stdout, proc.stderr):
            if stream is not None:
                stream.close()


def test_ws_server_cli_subprocess_real_local_narrowband_8k():
    """Real subprocess CLI --real-local --wire-sample-rate 8000 narrowband phone-rate e2e smoke test:
    launch ws_server.py --real-local --wire-sample-rate 8000 on an ephemeral 127.0.0.1 port,
    stream real recorded human speech (fixtures/audio/probe_clip_24k.pcm resampled to 8 kHz PCM16,
    320 B / 20 ms wire frames), verify server-side 8 kHz -> 16 kHz upsampling into Silero VAD +
    FasterWhisper STT + LocalLLM + Piper TTS + 16 kHz -> 8 kHz wire downsampling, verify JSON
    barge-in cancels live 8 kHz Piper TTS mid-reply with correlation id, verify Turn-3 recovery
    with fresh 8 kHz Piper TTS audio, and verify clean SIGTERM shutdown (exit 0, no traceback)."""
    import os
    import signal
    import subprocess
    import time
    import numpy as np

    from ws_server import resample_pcm16_mono

    repo_root = Path(__file__).resolve().parents[2]
    server_script = str(Path(__file__).with_name("ws_server.py"))
    fixture_path = repo_root / "fixtures" / "audio" / "probe_clip_24k.pcm"
    raw_24k = fixture_path.read_bytes()
    speech_8k = resample_pcm16_mono(raw_24k, 24000, 8000)
    # First 2.5 s of JFK speech at 8 kHz PCM16 + 0.9 s trailing silence for Silero VAD end-of-speech
    speech_part = speech_8k[: int(8000 * 2.5) * 2]
    silence_part = b"\x00\x00" * int(8000 * 0.9)
    wire_chunk_bytes = 320  # 20 ms @ 8 kHz mono PCM16 (160 samples)

    port = _free_port()
    env = os.environ.copy()
    env.update(
        {
            "VS_VAD": "silero",
            "VS_WHISPER_STT": "faster",
            "VS_WHISPER_LLM": "llama",
            "VS_WHISPER_TTS": "piper",
            "VS_ECHO_GUARD": "off",
        }
    )

    t_launch = time.monotonic()
    proc = subprocess.Popen(
        [
            sys.executable,
            server_script,
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--mode",
            "pipecat",
            "--real-local",
            "--wire-sample-rate",
            "8000",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )

    async def _client_session() -> dict:
        ws = None
        connect_deadline = time.monotonic() + 60.0
        while ws is None:
            assert proc.poll() is None, f"ws_server.py --real-local --wire-sample-rate 8000 exited early rc={proc.returncode}"
            try:
                ws = await websockets.connect(f"ws://127.0.0.1:{port}", max_size=None)
            except OSError:
                if time.monotonic() > connect_deadline:
                    raise
                await asyncio.sleep(0.1)
        ready_ms = (time.monotonic() - t_launch) * 1000.0

        async with ws:
            first = await asyncio.wait_for(ws.recv(), timeout=5.0)
            assert isinstance(first, str), f"expected pipeline.mode JSON handshake, got {type(first)}"
            assert json.loads(first) == {"type": "pipeline.mode", "mode": "pipecat"}

            # Turn 1: stream 8 kHz narrowband PCM16 at real-time 20 ms cadence (320 B/frame)
            turn1_events: list[dict] = []
            turn1_chunks: list[bytes] = []
            t_first_audio: float | None = None
            t_stt_final: float | None = None
            t_speech_end: float | None = None

            async def _recv_turn1():
                nonlocal t_first_audio, t_stt_final
                deadline = time.monotonic() + 25.0
                quiet_after_audio_deadline: float | None = None
                while time.monotonic() < deadline:
                    timeout = 0.25 if quiet_after_audio_deadline is not None else 0.5
                    try:
                        msg = await asyncio.wait_for(ws.recv(), timeout=timeout)
                    except asyncio.TimeoutError:
                        if quiet_after_audio_deadline is not None and time.monotonic() >= quiet_after_audio_deadline:
                            break
                        continue
                    if isinstance(msg, bytes):
                        if t_first_audio is None:
                            t_first_audio = time.monotonic()
                        turn1_chunks.append(msg)
                        quiet_after_audio_deadline = time.monotonic() + 0.5
                    else:
                        ev = json.loads(msg)
                        turn1_events.append(ev)
                        if ev.get("type") == "stt.final" and t_stt_final is None:
                            t_stt_final = time.monotonic()

            recv_task = asyncio.create_task(_recv_turn1())
            for i in range(0, len(speech_part), wire_chunk_bytes):
                await ws.send(speech_part[i : i + wire_chunk_bytes])
                await asyncio.sleep(0.020)
            t_speech_end = time.monotonic()
            for i in range(0, len(silence_part), wire_chunk_bytes):
                await ws.send(silence_part[i : i + wire_chunk_bytes])
                await asyncio.sleep(0.020)
            await recv_task

            turn1_pcm = b"".join(turn1_chunks)
            turn1_audio_bytes = len(turn1_pcm)
            stt_finals = [e.get("text", "") for e in turn1_events if e.get("type") == "stt.final"]
            assert stt_finals and any(str(t).strip() for t in stt_finals), (
                f"expected non-empty stt.final from 8 kHz narrowband speech, got {turn1_events}"
            )
            assert turn1_audio_bytes > 1600 and turn1_audio_bytes % 2 == 0, (
                f"expected valid 8 kHz Piper TTS PCM16 audio (>1600 B, even), got {turn1_audio_bytes} B; events={turn1_events}"
            )
            t1_rms = float(np.sqrt(np.mean(np.frombuffer(turn1_pcm, dtype=np.int16).astype(np.float64) ** 2)))
            assert t1_rms > 200.0, f"expected audible 8 kHz TTS output (rms > 200), got {t1_rms:.1f}"
            assert t_first_audio is not None and t_speech_end is not None
            stt_to_first_audio_ms = (
                round((t_first_audio - t_stt_final) * 1000.0, 1) if t_stt_final is not None else None
            )
            speech_end_to_first_audio_ms = round((t_first_audio - t_speech_end) * 1000.0, 1)

            # Turn 2: trigger a longer reply and barge in right after first 8 kHz TTS chunk arrives
            await ws.send(json.dumps({"type": "text", "text": "Count slowly from one to fifteen in words."}))
            pre_bi_audio_bytes = 0
            bi_deadline = time.monotonic() + 20.0
            while time.monotonic() < bi_deadline:
                msg = await asyncio.wait_for(ws.recv(), timeout=5.0)
                if isinstance(msg, bytes):
                    pre_bi_audio_bytes += len(msg)
                    break

            assert pre_bi_audio_bytes > 0, "expected 8 kHz Piper TTS audio before sending barge-in"
            t_bi = time.monotonic()
            await ws.send(json.dumps({"type": "bargein", "id": "cli-nb8k-bi-1"}))

            bargein_ack_ms: float | None = None
            post_bi_audio_before_ack = 0
            ack_deadline = time.monotonic() + 5.0
            while time.monotonic() < ack_deadline:
                msg = await asyncio.wait_for(ws.recv(), timeout=2.0)
                if isinstance(msg, bytes):
                    post_bi_audio_before_ack += len(msg)
                else:
                    ev = json.loads(msg)
                    if ev == {"type": "interrupted", "id": "cli-nb8k-bi-1"}:
                        bargein_ack_ms = round((time.monotonic() - t_bi) * 1000.0, 1)
                        break

            assert bargein_ack_ms is not None, "missing interrupted ack with id cli-nb8k-bi-1"

            # Drain briefly to ensure 8 kHz TTS audio stopped after barge-in ack
            post_ack_audio = 0
            drain_until = time.monotonic() + 0.4
            while time.monotonic() < drain_until:
                try:
                    msg = await asyncio.wait_for(ws.recv(), timeout=0.1)
                except asyncio.TimeoutError:
                    continue
                if isinstance(msg, bytes):
                    post_ack_audio += len(msg)
            assert post_ack_audio <= 2048, f"8 kHz TTS audio did not stop after barge-in ack: {post_ack_audio} B"

            # Turn 3: verify clean recovery on the same 8 kHz connection with fresh Piper TTS audio
            await ws.send(json.dumps({"type": "text", "text": "Say hello."}))
            t3_audio_bytes = 0
            t3_events: list[dict] = []
            t3_deadline = time.monotonic() + 15.0
            t3_quiet: float | None = None
            while time.monotonic() < t3_deadline:
                try:
                    msg = await asyncio.wait_for(ws.recv(), timeout=0.25)
                except asyncio.TimeoutError:
                    if t3_quiet is not None and time.monotonic() >= t3_quiet:
                        break
                    continue
                if isinstance(msg, bytes):
                    t3_audio_bytes += len(msg)
                    t3_quiet = time.monotonic() + 0.4
                else:
                    t3_events.append(json.loads(msg))

            assert t3_audio_bytes > 800, (
                f"expected fresh 8 kHz Piper TTS audio after barge-in recovery, got {t3_audio_bytes} B; events={t3_events}"
            )

        return {
            "wire_sample_rate": 8000,
            "ready_ms": round(ready_ms, 1),
            "turn1_transcript": stt_finals[0],
            "turn1_audio_bytes": turn1_audio_bytes,
            "turn1_audio_ms": round(turn1_audio_bytes / (8000 * 2) * 1000.0, 1),
            "turn1_rms": round(t1_rms, 1),
            "stt_to_first_audio_ms": stt_to_first_audio_ms,
            "speech_end_to_first_audio_ms": speech_end_to_first_audio_ms,
            "pre_bi_audio_bytes": pre_bi_audio_bytes,
            "bargein_ack_ms": bargein_ack_ms,
            "post_bi_audio_before_ack": post_bi_audio_before_ack,
            "post_ack_audio": post_ack_audio,
            "turn3_audio_bytes": t3_audio_bytes,
        }

    try:
        metrics = asyncio.run(_client_session())
        t_sig = time.monotonic()
        proc.send_signal(signal.SIGTERM)
        try:
            rc = proc.wait(timeout=15.0)
        except subprocess.TimeoutExpired:
            raise AssertionError("ws_server.py --real-local --wire-sample-rate 8000 did not exit within 15 s of SIGTERM")
        shutdown_ms = round((time.monotonic() - t_sig) * 1000.0, 1)
        _out, err = proc.communicate(timeout=5.0)
        assert rc == 0, f"ws_server.py --real-local --wire-sample-rate 8000 exited rc={rc} after SIGTERM; stderr tail: {err[-1500:]}"
        assert "Traceback" not in err, f"traceback on SIGTERM shutdown: {err[-1500:]}"
        metrics["sigterm_rc"] = rc
        metrics["sigterm_shutdown_ms"] = shutdown_ms
        print(f"cli_subprocess_real_local_narrowband_8k metrics: {metrics}")
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5.0)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5.0)
        for stream in (proc.stdout, proc.stderr):
            if stream is not None:
                stream.close()


def test_serializer_wire_config_negotiation_and_reset():
    """wire.config dynamically switches per-connection PCM16 wire rate and resets on disconnect."""
    ser = RawPcmSpeakSerializer(
        input_sample_rate=16000,
        pipeline_sample_rate=16000,
        output_sample_rate=16000,
    )

    async def _run():
        # Invalid values are ignored without changing wire rate
        for bad in (44100, 0, -8000, True, "8000", None):
            assert await ser.deserialize(json.dumps({"type": "wire.config", "sample_rate": bad})) is None
        assert ser.input_sample_rate == 16000
        assert ser.output_sample_rate == 16000

        # Switch to 8 kHz phone-width narrowband
        ack_8k = await ser.deserialize(json.dumps({"type": "wire.config", "sample_rate": 8000}))
        assert isinstance(ack_8k, OutputTransportMessageUrgentFrame)
        assert ack_8k.message == {"type": "wire.config", "sample_rate": 8000}
        assert ser.input_sample_rate == 8000
        assert ser.output_sample_rate == 8000

        # 20 ms at 8 kHz (160 samples = 320 bytes) resamples to 16 kHz (320 samples = 640 bytes)
        pcm_8k = b"\x10\x00" * 160
        f_in = await ser.deserialize(pcm_8k)
        assert isinstance(f_in, InputAudioRawFrame)
        assert f_in.sample_rate == 16000
        assert len(f_in.audio) == 640

        # Outbound 20 ms at 16 kHz (640 bytes) resamples down to 8 kHz (320 bytes)
        tts_16k = TTSAudioRawFrame(audio=b"\x20\x00" * 320, sample_rate=16000, num_channels=1)
        out_8k = await ser.serialize(tts_16k)
        assert isinstance(out_8k, bytes) and len(out_8k) == 320

        # Switch back to 16 kHz wideband
        ack_16k = await ser.deserialize(json.dumps({"type": "wire.config", "sample_rate": 16000}))
        assert isinstance(ack_16k, OutputTransportMessageUrgentFrame)
        assert ack_16k.message == {"type": "wire.config", "sample_rate": 16000}
        out_16k = await ser.serialize(tts_16k)
        assert isinstance(out_16k, bytes) and len(out_16k) == 640

        # Switch to 8 kHz then reset_session() (client disconnect) restores startup 16 kHz defaults
        await ser.deserialize(json.dumps({"type": "wire.config", "sample_rate": 8000}))
        assert ser.input_sample_rate == 8000 and ser.output_sample_rate == 8000
        ser.reset_session()
        assert ser.input_sample_rate == 16000 and ser.output_sample_rate == 16000

    asyncio.run(_run())


def test_wire_config_resets_hands_free_echo_cancel_and_bargein_only_on_rate_change(monkeypatch):
    """Mid-connection wire.config sample-rate switches must reset hands-free EchoCancelIn
    (PlaybackRef + MDF weights + lag/ERL) and AcousticBargeIn streak so narrowband 8 kHz and
    wideband 16 kHz segments never mix, while same-rate no-ops preserve converged state."""
    from pipecat.frames.frames import OutputTransportMessageUrgentFrame
    from ws_server import (
        HANDS_FREE_ECHO_DEFAULTS,
        RawPcmSpeakSerializer,
        build_ws_processors,
        build_ws_transport,
    )

    monkeypatch.setenv("VS_VAD", "silero")
    monkeypatch.setenv("VS_WHISPER_STT", "stub")
    monkeypatch.setenv("VS_WHISPER_LLM", "stub")
    monkeypatch.setenv("VS_WHISPER_TTS", "stub")
    for k in HANDS_FREE_ECHO_DEFAULTS:
        monkeypatch.delenv(k, raising=False)

    async def _run():
        # 1. RawPcmSpeakSerializer fires on_wire_config only on real rate changes
        ser = RawPcmSpeakSerializer(input_sample_rate=16000, output_sample_rate=16000)
        changes: list[int] = []
        ser.on_wire_config = changes.append

        # Same-rate 16000 -> acked, callback NOT invoked
        ack_same = await ser.deserialize(json.dumps({"type": "wire.config", "sample_rate": 16000}))
        assert isinstance(ack_same, OutputTransportMessageUrgentFrame)
        assert ack_same.message == {"type": "wire.config", "sample_rate": 16000}
        assert changes == []

        # Unsupported rate -> ignored
        assert await ser.deserialize(json.dumps({"type": "wire.config", "sample_rate": 44100})) is None
        assert changes == []

        # 16000 -> 8000 -> callback invoked once
        ack_8k = await ser.deserialize(json.dumps({"type": "wire.config", "sample_rate": 8000}))
        assert isinstance(ack_8k, OutputTransportMessageUrgentFrame)
        assert ack_8k.message == {"type": "wire.config", "sample_rate": 8000}
        assert changes == [8000]

        # 8000 -> 8000 no-op -> callback NOT invoked again
        assert isinstance(
            await ser.deserialize(json.dumps({"type": "wire.config", "sample_rate": 8000})),
            OutputTransportMessageUrgentFrame,
        )
        assert changes == [8000]

        # 8000 -> 16000 -> callback invoked
        assert isinstance(
            await ser.deserialize(json.dumps({"type": "wire.config", "sample_rate": 16000})),
            OutputTransportMessageUrgentFrame,
        )
        assert changes == [8000, 16000]

        # 2. build_ws_processors(use_real_local=True, hands_free=True) wires on_wire_config
        transport = build_ws_transport(host="127.0.0.1", port=0)
        procs = build_ws_processors(
            transport=transport, mode="pipecat", use_real_local=True, hands_free=True
        )
        ec = next((p for p in procs if type(p).__name__ == "EchoCancelIn"), None)
        bi = next((p for p in procs if type(p).__name__ == "AcousticBargeIn"), None)
        ws_ser = transport._params.serializer
        assert ec is not None and bi is not None
        assert isinstance(ws_ser, RawPcmSpeakSerializer)
        assert ws_ser.on_wire_config is not None

        # Dirty EchoCancelIn + PlaybackRef + BotSpeechMonitor + AcousticBargeIn to simulate converged 16 kHz state
        ec.last_lag = 480
        ec._level_erl = 0.02
        ec._aec_converged = True
        ec.guard.Wf[:] = 1.0 + 0.0j
        ec.ref.write(b"\x12\x00" * 320, 16000)
        bi.monitor.speaking = True
        bi._dt_streak = 2
        assert len(ec.ref.segs) == 1
        assert bi.monitor.speaking is True

        # Same-rate 16 kHz wire.config must NOT wipe converged AEC or monitor state
        await ws_ser.deserialize(json.dumps({"type": "wire.config", "sample_rate": 16000}))
        assert ec.last_lag == 480
        assert ec._aec_converged is True
        assert len(ec.ref.segs) == 1
        assert bi.monitor.speaking is True
        assert bi._dt_streak == 2

        # Mid-call 16 kHz -> 8 kHz switch MUST reset EchoCancelIn, PlaybackRef, BotSpeechMonitor, and AcousticBargeIn
        ack = await ws_ser.deserialize(json.dumps({"type": "wire.config", "sample_rate": 8000}))
        assert isinstance(ack, OutputTransportMessageUrgentFrame)
        assert ack.message == {"type": "wire.config", "sample_rate": 8000}
        assert ec.last_lag is None
        assert ec._level_erl is None
        assert ec._aec_converged is False
        assert float(abs(ec.guard.Wf).sum()) == 0.0
        assert ec.ref.segs == [] and ec.ref.cut_active is True
        assert bi.monitor.speaking is False
        assert bi._dt_streak == 0

    asyncio.run(_run())


def test_mid_utterance_wire_config_rearms_bot_speech_monitor_on_post_switch_audio(monkeypatch):
    """Mid-utterance wire.config clears BotSpeechMonitor on rate switch, then re-arms it
    as soon as queued post-switch TTS audio continues streaming on the wire so acoustic
    barge-in remains active for the rest of the utterance (while between-turn wire.config
    with no trailing wire audio stays False)."""
    from pipecat.frames.frames import OutputAudioRawFrame
    from ws_server import (
        HANDS_FREE_ECHO_DEFAULTS,
        BotSpeechMonitor,
        RawPcmSpeakSerializer,
        build_ws_processors,
        build_ws_transport,
    )

    # 1. Unit check on BotSpeechMonitor.on_wire_audio_out clock window
    now = [10.0]
    mon = BotSpeechMonitor(clock=lambda: now[0])
    assert mon.speaking is False
    mon.on_wire_audio_out(640, 16000)  # 20 ms chunk -> armed for ~70 ms
    assert mon.speaking is True
    now[0] = 10.05
    assert mon.speaking is True
    now[0] = 10.08
    assert mon.speaking is False

    # 2. Integrated hands-free build_ws_processors wiring
    monkeypatch.setenv("VS_VAD", "silero")
    monkeypatch.setenv("VS_WHISPER_STT", "stub")
    monkeypatch.setenv("VS_WHISPER_LLM", "stub")
    monkeypatch.setenv("VS_WHISPER_TTS", "stub")
    for k in HANDS_FREE_ECHO_DEFAULTS:
        monkeypatch.delenv(k, raising=False)

    async def _run():
        transport = build_ws_transport(host="127.0.0.1", port=0)
        procs = build_ws_processors(
            transport=transport, mode="pipecat", use_real_local=True, hands_free=True
        )
        bi = next(p for p in procs if type(p).__name__ == "AcousticBargeIn")
        ec = next(p for p in procs if type(p).__name__ == "EchoCancelIn")
        ws_ser = transport._params.serializer
        assert isinstance(ws_ser, RawPcmSpeakSerializer)

        # Simulate active bot speech then mid-utterance 16 kHz -> 8 kHz wire.config
        bi.monitor.speaking = True
        ack = await ws_ser.deserialize(json.dumps({"type": "wire.config", "sample_rate": 8000}))
        assert ack is not None
        # Immediately after switch (before post-switch audio): cleared (prevents between-turn phantom barge-in)
        assert bi.monitor.speaking is False

        # Queued post-switch OutputAudioRawFrame continues streaming -> resampled to 8 kHz (320 B)
        # AND re-arms BotSpeechMonitor + feeds PlaybackRef so acoustic barge-in stays alive
        out = await ws_ser.serialize(
            OutputAudioRawFrame(audio=b"\x10\x00" * 320, sample_rate=16000, num_channels=1)
        )
        assert isinstance(out, bytes) and len(out) == 320
        assert bi.monitor.speaking is True
        assert ec.ref.clock() < ec.ref.play_end

    asyncio.run(_run())



def test_serializer_rejects_bad_rates_and_sanitizes_malformed_frames():
    import pytest
    from pipecat.frames.frames import InputAudioRawFrame, OutputAudioRawFrame, TranscriptionFrame
    from ws_server import RawPcmSpeakSerializer, resample_pcm16_mono

    for bad_kwargs in (
        {"input_sample_rate": 0},
        {"input_sample_rate": -16000},
        {"input_sample_rate": True},
        {"input_channels": 0},
        {"input_channels": False},
        {"pipeline_sample_rate": 0},
        {"output_sample_rate": -8000},
        {"output_sample_rate": True},
    ):
        with pytest.raises(ValueError):
            RawPcmSpeakSerializer(**bad_kwargs)

    # resample_pcm16_mono rejects bool/non-positive rates safely
    assert resample_pcm16_mono(b"\x01\x00\x02\x00", True, 16000) == b"\x01\x00\x02\x00"  # type: ignore[arg-type]

    ser = RawPcmSpeakSerializer(input_sample_rate=16000, pipeline_sample_rate=16000, output_sample_rate=16000)

    async def _run():
        # 1-byte truncated PCM16 returns None; odd 5-byte trims to 4 bytes
        assert await ser.deserialize(b"\x01") is None
        f = await ser.deserialize(b"\x01\x00\x02\x00\x03")
        assert isinstance(f, InputAudioRawFrame) and len(f.audio) == 4

        # OutputAudioRawFrame with 1 byte returns None; 5 bytes trims to 4 bytes
        assert await ser.serialize(OutputAudioRawFrame(audio=b"\x01", sample_rate=16000, num_channels=1)) is None
        out = await ser.serialize(OutputAudioRawFrame(audio=b"\x01\x00\x02\x00\x03", sample_rate=16000, num_channels=1))
        assert out == b"\x01\x00\x02\x00"

        # Non-string text (null/dict/int) must NOT become TranscriptionFrame("None")
        assert await ser.deserialize(json.dumps({"type": "text", "text": None})) is None
        assert await ser.deserialize(json.dumps({"type": "text", "text": 123})) is None
        assert await ser.deserialize(json.dumps({"type": "text", "text": {"a": 1}})) is None
        tf = await ser.deserialize(json.dumps({"type": "text", "text": "  hello  ", "user_id": 42, "timestamp": None}))
        assert isinstance(tf, TranscriptionFrame) and tf.text == "hello" and tf.user_id == "ws-user"

        # Barge-in IDs reject bool/dict and cap queue at 64
        await ser.deserialize(json.dumps({"type": "bargein", "id": True}))
        await ser.deserialize(json.dumps({"type": "bargein", "id": {"bad": 1}}))
        assert ser._pending_bargein_ids == []
        for i in range(80):
            await ser.deserialize(json.dumps({"type": "bargein", "id": f"b-{i}"}))
        assert len(ser._pending_bargein_ids) == 64
        assert ser._pending_bargein_ids[0] == "b-16" and ser._pending_bargein_ids[-1] == "b-79"

    asyncio.run(_run())


def test_bot_speech_monitor_guards_bad_metadata_rates_and_clock():
    from pipecat.frames.frames import OutputAudioRawFrame, TTSStoppedFrame
    from ws_server import BotSpeechMonitor

    now = [float("nan")]
    mon = BotSpeechMonitor(clock=lambda: now[0])
    assert mon.speaking is False

    # Bad mark_interrupted inputs do not raise or corrupt _cut_below_id
    mon.mark_interrupted(50)
    for bad in (True, False, -1, None, "99"):
        mon.mark_interrupted(bad)  # type: ignore[arg-type]
    assert mon._cut_below_id == 50

    # Bad vs_turn_src_id metadata does not crash _is_stale
    f = OutputAudioRawFrame(audio=b"\x01\x00" * 160, sample_rate=-16000, num_channels=1)
    f.num_channels = 0
    f.id = 100
    f.metadata["vs_turn_src_id"] = "not-an-int"
    assert mon.on_frame(f) is True
    assert mon.speaking is True

    # Bool/non-positive on_wire_audio_out is ignored
    mon.speaking = False
    mon.on_wire_audio_out(True, 16000)  # type: ignore[arg-type]
    mon.on_wire_audio_out(-100, 16000)
    assert mon.speaking is False
    mon.on_wire_audio_out(640, -16000)
    assert mon.speaking is True
    assert mon.on_frame(TTSStoppedFrame()) is True


def test_acoustic_bargein_hardens_env_and_non_finite_dt_rms(monkeypatch):
    import pytest
    from pipecat.frames.frames import InputAudioRawFrame, InterruptionFrame
    from pipecat.pipeline.pipeline import Pipeline
    from pipecat.tests.utils import run_test
    from ws_server import AcousticBargeIn, BotSpeechMonitor

    monkeypatch.setenv("VS_ACOUSTIC_FAST_DT_FRAMES", "bad-int")
    monkeypatch.setenv("VS_ACOUSTIC_FAST_DT_MIN_RMS", "nan")
    bi = AcousticBargeIn(BotSpeechMonitor())
    assert bi.fast_dt_frames == 0
    assert bi.fast_dt_min_rms == 3500.0

    monkeypatch.setenv("VS_ACOUSTIC_FAST_DT_FRAMES", "-3")
    monkeypatch.setenv("VS_ACOUSTIC_FAST_DT_MIN_RMS", "-100")
    bi2 = AcousticBargeIn(BotSpeechMonitor())
    assert bi2.fast_dt_frames == 0
    assert bi2.fast_dt_min_rms == 3500.0

    for bad_kw in (
        {"fast_dt_frames": True},
        {"fast_dt_min_rms": True},
        {"fast_dt_min_rms": float("nan")},
        {"fast_dt_min_rms": float("inf")},
        {"fast_dt_min_rms": 0.0},
    ):
        with pytest.raises(ValueError):
            AcousticBargeIn(BotSpeechMonitor(), **bad_kw)

    # Non-finite / bool / string vs_dt_rms must not crash or false-trigger barge-in
    mon = BotSpeechMonitor()
    mon.speaking = True
    bi3 = AcousticBargeIn(mon, fast_dt_frames=2, fast_dt_min_rms=1000.0)
    frames = []
    for bad_rms in (float("inf"), float("nan"), -5000.0, True, "99999", None):
        fr = InputAudioRawFrame(audio=b"\x00\x00" * 160, sample_rate=16000, num_channels=1)
        fr.metadata["vs_dt_rms"] = bad_rms
        frames.append(fr)
    down, _ = asyncio.run(run_test(Pipeline([bi3]), frames_to_send=frames))
    assert bi3.bargeins == 0
    assert not any(isinstance(f, InterruptionFrame) for f in down)


def test_speak_state_forwarder_bounds_pending_and_ignores_non_dict():
    from ws_server import SpeakStateForwarder

    fwd = SpeakStateForwarder()
    fwd.record("not-a-dict")  # type: ignore[arg-type]
    assert fwd._pending == []
    fwd.record({"type": "pipeline.mode", "mode": "pipecat"})
    for i in range(300):
        fwd.record({"type": "stt.partial", "seq": i})
    assert len(fwd._pending) == 256
    assert fwd._pending[-1]["seq"] == 299
    assert fwd._last_mode_event == {"type": "pipeline.mode", "mode": "pipecat"}


def test_stub_mode_disconnect_resets_stub_llm_and_build_ws_transport_validates_port():
    import pytest
    from ws_server import build_ws_processors, build_ws_transport

    for bad_port in (-1, 65536, True):
        with pytest.raises(ValueError, match="port"):
            build_ws_transport(port=bad_port)  # type: ignore[arg-type]

    async def _run():
        transport = build_ws_transport(host="127.0.0.1", port=0)
        procs = build_ws_processors(transport=transport, mode="pipecat", use_real_local=False)
        stub_llm = next(p for p in procs if type(p).__name__ == "StubLLM")
        stub_tts = next(p for p in procs if type(p).__name__ == "StubTTS")
        stub_tts.speaking = True
        assert stub_llm.cut_below_id == 0
        await transport._vs_disconnect_cb()
        assert stub_llm.cut_below_id > 0
        assert stub_tts.cut_below_id == stub_llm.cut_below_id
        assert stub_tts.speaking is False

    asyncio.run(_run())


def test_build_ws_processors_hands_free_does_not_leak_env(monkeypatch):
    """hands_free=True must apply HANDS_FREE_ECHO_DEFAULTS only during construction and restore os.environ."""
    import os
    from ws_server import (
        HANDS_FREE_ECHO_DEFAULTS,
        build_ws_processors,
        build_ws_transport,
        dry_construct,
    )

    for k in HANDS_FREE_ECHO_DEFAULTS:
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("VS_VAD", "silero")
    monkeypatch.setenv("VS_WHISPER_STT", "stub")
    monkeypatch.setenv("VS_WHISPER_LLM", "stub")
    monkeypatch.setenv("VS_WHISPER_TTS", "stub")
    monkeypatch.setenv("VS_ECHO_LEVEL_MAX_RATIO", "0.65")

    t1 = build_ws_transport(host="127.0.0.1", port=0)
    procs_hf = build_ws_processors(
        transport=t1, mode="pipecat", use_real_local=True, hands_free=True
    )
    ec = next((p for p in procs_hf if type(p).__name__ == "EchoCancelIn"), None)
    bi = next((p for p in procs_hf if type(p).__name__ == "AcousticBargeIn"), None)
    assert ec is not None
    assert bi is not None
    assert bi.fast_dt_frames == 3
    assert bi.fast_dt_min_rms == 3500.0
    assert ec.level_max_ratio == 0.65

    # Caller override preserved; none of the unset defaults leaked into os.environ
    assert os.environ.get("VS_ECHO_LEVEL_MAX_RATIO") == "0.65"
    for k in HANDS_FREE_ECHO_DEFAULTS:
        if k != "VS_ECHO_LEVEL_MAX_RATIO":
            assert k not in os.environ, f"hands_free leaked {k} into os.environ"

    # Subsequent non-hands-free build in the same process must not inherit EchoCancelIn
    t2 = build_ws_transport(host="127.0.0.1", port=0)
    procs_plain = build_ws_processors(
        transport=t2, mode="pipecat", use_real_local=True, hands_free=False
    )
    assert not any(type(p).__name__ == "EchoCancelIn" for p in procs_plain)

    # dry_construct with hands_free=True also leaves os.environ clean and reports processors accurately
    dc = dry_construct(mode="pipecat", use_real_local=True, hands_free=True)
    assert dc["ok"] is True
    assert dc["hands_free"] is True
    assert "EchoCancelIn" in dc["processor_types"]
    assert dc["processor_types"][0] == "SingleClientWebsocketServerInputTransport"
    assert dc["processor_types"][-1] == "SingleClientWebsocketServerOutputTransport"
    assert dc["processor_count"] == len(dc["processor_types"])
    for k in HANDS_FREE_ECHO_DEFAULTS:
        if k != "VS_ECHO_LEVEL_MAX_RATIO":
            assert k not in os.environ, f"dry_construct leaked {k} into os.environ"

def test_cycle559_ws_server_overflow_metadata_memoryview_and_input_guards():
    """Cycle 559: ws_server guards huge-int overflow, bool clocks, released/0-D memoryview,
    non-dict frame.metadata, non-ASCII env digits, and invalid host/mode/emit inputs."""
    import json
    import math
    import os
    import pytest
    import ws_server as ws_mod
    from pipecat.frames.frames import Frame, InputAudioRawFrame, InterruptionFrame, OutputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection

    async def _run() -> None:
        # 1. _is_pos_int bounds & _safe_clock rejects bool and huge int overflow
        assert not ws_mod._is_pos_int(10**400)
        assert not ws_mod._is_pos_int(True)
        assert ws_mod._to_finite_float(True) is None
        assert ws_mod._to_finite_float(10**400) is None
        t_bool = ws_mod._safe_clock(lambda: True)  # type: ignore[arg-type]
        assert isinstance(t_bool, float) and math.isfinite(t_bool)
        t_huge = ws_mod._safe_clock(lambda: 10**400)  # type: ignore[arg-type]
        assert math.isfinite(t_huge)

        # 2. Released memoryview and huge sample rates in resample_pcm16_mono
        mv = memoryview(bytearray(b"\x01\x00\x02\x00"))
        mv.release()
        assert ws_mod.resample_pcm16_mono(mv, 8000, 16000) == b""  # type: ignore[arg-type]
        pcm4 = b"\x01\x00\x02\x00"
        assert ws_mod.resample_pcm16_mono(pcm4, 10**400, 16000) == pcm4
        assert ws_mod.resample_pcm16_mono(pcm4, 8000, 10**400) == pcm4

        # 3. RawPcmSpeakSerializer: released memoryview audio/data & non-dict InterruptionFrame.metadata
        ser = ws_mod.RawPcmSpeakSerializer(input_sample_rate=16000, output_sample_rate=16000)
        assert await ser.deserialize(mv) is None  # type: ignore[arg-type]
        out_frame = OutputAudioRawFrame(audio=b"\x00\x00", sample_rate=16000, num_channels=1)
        out_frame.audio = mv  # type: ignore[assignment]
        assert await ser.serialize(out_frame) is None
        inter = InterruptionFrame()
        inter.metadata = ["not-a-dict"]  # type: ignore[assignment]
        serialized_inter = await ser.serialize(inter)
        assert serialized_inter is not None
        assert json.loads(serialized_inter) == {"type": "interrupted"}

        # 4. SpeakStateForwarder: non-callable emit & non-dict InterruptionFrame.metadata
        with pytest.raises(TypeError, match="callable"):
            ws_mod.SpeakStateForwarder(emit=123)  # type: ignore[arg-type]
        fwd = ws_mod.SpeakStateForwarder()
        pushed: list[Frame] = []

        async def _cap_push(f, d=FrameDirection.DOWNSTREAM):
            pushed.append(f)

        fwd.push_frame = _cap_push  # type: ignore[method-assign]
        await fwd.process_frame(inter, FrameDirection.DOWNSTREAM)
        assert any(isinstance(f, InterruptionFrame) for f in pushed)

        # 5. BotSpeechMonitor: released & 0-D memoryview, huge sample_rate/num_channels/n_bytes
        mon = ws_mod.BotSpeechMonitor(clock=lambda: 100.0)
        mv0 = memoryview(b"\x01\x02").cast("H", shape=())
        f_mv = OutputAudioRawFrame(audio=b"\x00\x00", sample_rate=16000, num_channels=1)
        f_mv.audio = mv  # type: ignore[assignment]
        assert mon.on_frame(f_mv) is True
        assert not mon.speaking
        f_mv0 = OutputAudioRawFrame(audio=b"\x00\x00", sample_rate=16000, num_channels=1)
        f_mv0.audio = mv0  # type: ignore[assignment]
        assert mon.on_frame(f_mv0) is True
        assert mon.speaking  # 0-D memoryview has nbytes == 2
        mon.speaking = False
        f_huge_sr = OutputAudioRawFrame(audio=b"\x00\x00" * 160, sample_rate=16000, num_channels=1)
        f_huge_sr.sample_rate = 10**400
        f_huge_sr.num_channels = 10**400
        assert mon.on_frame(f_huge_sr) is True
        assert mon.speaking  # fell back to 16000 Hz / 1 ch instead of OverflowError
        mon.speaking = False
        mon.on_wire_audio_out(10**400, 16000)
        assert not mon.speaking
        mon.on_wire_audio_out(320, 10**400)
        assert mon.speaking

        # 6. AcousticBargeIn: huge-int fast_dt_min_rms raises ValueError; huge vs_dt_rms ignored
        with pytest.raises(ValueError, match="fast_dt_min_rms"):
            ws_mod.AcousticBargeIn(mon, fast_dt_frames=2, fast_dt_min_rms=10**400)
        bi = ws_mod.AcousticBargeIn(mon, fast_dt_frames=2, fast_dt_min_rms=1000.0)
        bi_pushed: list[Frame] = []

        async def _bi_push(f, d=FrameDirection.DOWNSTREAM):
            bi_pushed.append(f)

        bi.push_frame = _bi_push  # type: ignore[method-assign]
        mon.speaking = True
        in_f = InputAudioRawFrame(audio=b"\x00\x00" * 160, sample_rate=16000, num_channels=1)
        in_f.metadata["vs_dt_rms"] = 10**400
        await bi.process_frame(in_f, FrameDirection.DOWNSTREAM)
        assert bi.fast_dt_bargeins == 0
        assert len(bi_pushed) == 1

        # 7. Non-ASCII digits in env parsers & build_ws_transport / build_ws_processors validation
        old_frames = os.environ.get("VS_ACOUSTIC_FAST_DT_FRAMES")
        old_rms = os.environ.get("VS_ACOUSTIC_FAST_DT_MIN_RMS")
        try:
            os.environ["VS_ACOUSTIC_FAST_DT_FRAMES"] = "\u0664"
            os.environ["VS_ACOUSTIC_FAST_DT_MIN_RMS"] = "\u0665\u0660\u0660"
            assert ws_mod._parse_nonneg_int_env("VS_ACOUSTIC_FAST_DT_FRAMES", 7) == 7
            assert ws_mod._parse_pos_finite_float_env("VS_ACOUSTIC_FAST_DT_MIN_RMS", 3500.0) == 3500.0
        finally:
            if old_frames is None:
                os.environ.pop("VS_ACOUSTIC_FAST_DT_FRAMES", None)
            else:
                os.environ["VS_ACOUSTIC_FAST_DT_FRAMES"] = old_frames
            if old_rms is None:
                os.environ.pop("VS_ACOUSTIC_FAST_DT_MIN_RMS", None)
            else:
                os.environ["VS_ACOUSTIC_FAST_DT_MIN_RMS"] = old_rms

        with pytest.raises(ValueError, match="host"):
            ws_mod.build_ws_transport(host="   ", port=0)
        with pytest.raises(ValueError, match="host"):
            ws_mod.build_ws_transport(host=None, port=0)  # type: ignore[arg-type]
        t_ok = ws_mod.build_ws_transport(host="127.0.0.1", port=0)
        with pytest.raises(ValueError, match="pipeline.mode"):
            ws_mod.build_ws_processors(transport=t_ok, mode=["pipecat"])  # type: ignore[arg-type]
        with pytest.raises(TypeError, match="callable"):
            ws_mod.build_ws_processors(transport=t_ok, emit="not-callable")  # type: ignore[arg-type]

    asyncio.run(_run())


def test_cycle569_serializer_strict_json_and_monitor_play_end_overflow():
    """Cycle 569: RawPcmSpeakSerializer rejects NaN/Inf/unserializable messages cleanly;
    BotSpeechMonitor never latches _play_end to inf on extreme clock values."""
    import math
    from pipecat.frames.frames import (
        OutputAudioRawFrame,
        OutputTransportMessageFrame,
        OutputTransportMessageUrgentFrame,
    )

    import ws_server as ws_mod

    async def _run():
        ser = ws_mod.RawPcmSpeakSerializer()
        # NaN / Inf / non-serializable transport messages must return None instead of
        # emitting invalid JSON or crashing the serializer.
        assert await ser.serialize(OutputTransportMessageFrame(message={"v": float("nan")})) is None
        assert await ser.serialize(OutputTransportMessageUrgentFrame(message={"v": float("inf")})) is None
        assert await ser.serialize(OutputTransportMessageFrame(message={"bad": object()})) is None
        # Valid JSON still serializes cleanly.
        valid = await ser.serialize(OutputTransportMessageUrgentFrame(message={"type": "ping", "n": 1}))
        assert valid == '{"type": "ping", "n": 1}'

        # BotSpeechMonitor: extreme clock values near float max must not latch _play_end to inf.
        clock_val = [1e308]
        mon = ws_mod.BotSpeechMonitor(clock=lambda: clock_val[0])
        mon.on_frame(OutputAudioRawFrame(audio=b"\x00\x00" * 160, sample_rate=16000, num_channels=1))
        assert math.isfinite(mon._play_end)
        mon.on_wire_audio_out(320, sample_rate=16000)
        assert math.isfinite(mon._play_end)

        # Even if clock returns max finite float where +dur_s would overflow to inf, _play_end stays finite.
        clock_val[0] = sys.float_info.max
        mon2 = ws_mod.BotSpeechMonitor(clock=lambda: clock_val[0])
        mon2._play_end = 10.0
        mon2.on_frame(OutputAudioRawFrame(audio=b"\x00\x00" * 16000, sample_rate=16000, num_channels=1))
        assert math.isfinite(mon2._play_end)
        mon2.on_wire_audio_out(32000, sample_rate=16000)
        assert math.isfinite(mon2._play_end)

    asyncio.run(_run())


def test_cycle581_bargein_id_correlation_pending_mode_sync_and_no_ec_wire_config(monkeypatch):
    """Cycle 581:
    1. An ID-less bargein frame must not steal a queued ID from a subsequent ID-tagged bargein.
    2. _pending_mode clears once get_mode() reflects the switched mode even if forward_speak_events=False.
    3. build_ws_processors(use_real_local=True, hands_free=False) wires ser.on_wire_config to reset
       BotSpeechMonitor and AcousticBargeIn even when EchoCancelIn is disabled.
    """
    import ws_server as ws_mod
    from pipecat.frames.frames import InterruptionFrame

    monkeypatch.delenv("VS_ECHO_GUARD", raising=False)
    monkeypatch.setenv("VS_VAD", "silero")

    async def _run():
        ser = ws_mod.RawPcmSpeakSerializer()
        # 1. ID-less bargein followed by ID-tagged bargein must preserve exact ID correlation.
        f_noid = await ser.deserialize(json.dumps({"type": "bargein"}))
        f_with_id = await ser.deserialize(json.dumps({"type": "bargein", "id": "b-42"}))
        assert isinstance(f_noid, InterruptionFrame)
        assert isinstance(f_with_id, InterruptionFrame)
        w1 = await ser.serialize(f_noid)
        w2 = await ser.serialize(f_with_id)
        assert json.loads(w1) == {"type": "interrupted"}
        assert json.loads(w2) == {"type": "interrupted", "id": "b-42"}
        assert ser._pending_bargein_ids == []

        # Legacy fallback still works for externally constructed InterruptionFrame without bargein_id metadata.
        ser._pending_bargein_ids.append("legacy-1")
        w3 = await ser.serialize(InterruptionFrame())
        assert json.loads(w3) == {"type": "interrupted", "id": "legacy-1"}
        assert ser._pending_bargein_ids == []

        # 2. _pending_mode clears once get_mode() catches up, so subsequent external mode changes are not shadowed.
        current_mode = ["pipecat"]
        ser.get_mode = lambda: current_mode[0]
        sw1 = await ser.deserialize(json.dumps({"type": "pipeline.mode", "mode": "whisper_loop"}))
        assert isinstance(sw1, InterruptionFrame)
        assert ser._pending_mode == "whisper_loop"
        # Simulate bridge switching without OutputTransportMessageFrame ever being serialized (forward_speak_events=False)
        current_mode[0] = "whisper_loop"
        # Duplicate request for whisper_loop clears _pending_mode and stays a no-op
        assert await ser.deserialize(json.dumps({"type": "pipeline.mode", "mode": "whisper_loop"})) is None
        assert ser._pending_mode is None
        # External change back to pipecat now lets whisper_loop switch trigger cleanly
        current_mode[0] = "pipecat"
        sw2 = await ser.deserialize(json.dumps({"type": "pipeline.mode", "mode": "whisper_loop"}))
        assert isinstance(sw2, InterruptionFrame)

        # 3. Non-EC use_real_local=True wires ser.on_wire_config to reset monitor + AcousticBargeIn.
        transport = ws_mod.build_ws_transport(host="127.0.0.1", port=0)
        procs = ws_mod.build_ws_processors(
            transport=transport,
            mode="pipecat",
            use_real_local=True,
            hands_free=False,
            acoustic_bargein=True,
        )
        ec = next((p for p in procs if type(p).__name__ == "EchoCancelIn"), None)
        bi = next((p for p in procs if type(p).__name__ == "AcousticBargeIn"), None)
        ws_ser = transport._params.serializer
        assert ec is None and bi is not None
        assert isinstance(ws_ser, ws_mod.RawPcmSpeakSerializer)
        assert ws_ser.on_wire_config is not None
        bi.monitor.speaking = True
        bi._dt_streak = 3
        await ws_ser.deserialize(json.dumps({"type": "wire.config", "sample_rate": 8000}))
        assert bi.monitor.speaking is False
        assert bi._dt_streak == 0

    asyncio.run(_run())


def test_cycle593_ws_server_cancel_frame_disconnect_isolation_and_deep_json():
    """Cycle 593:
    1. CancelFrame clears SpeakStateForwarder pending queue without flushing stale events,
       clears BotSpeechMonitor / BotSpeechTap speaking state, and resets AcousticBargeIn.
    2. reset_vad_processor() still resets VADController state to QUIET even when analyzer
       model.reset_states() raises.
    3. _on_disconnect() runs every remaining cleanup step (bridge, forwarder, serializer
       reset_session, and downstream disconnect InterruptionFrame) even if an earlier reset
       raises, then re-raises the first error.
    4. RawPcmSpeakSerializer.deserialize() returns None cleanly on deeply nested JSON
       triggering RecursionError.
    """
    import ws_server as ws_mod
    from pipecat.audio.vad.vad_analyzer import VADState
    from pipecat.frames.frames import (
        CancelFrame,
        InterruptionFrame,
        OutputTransportMessageUrgentFrame,
        TTSStartedFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection

    async def _run():
        # 1a. SpeakStateForwarder drops pending events on CancelFrame instead of flushing them.
        fwd = ws_mod.SpeakStateForwarder()
        pushed_fwd = []

        async def _capture_fwd(frame, direction=FrameDirection.DOWNSTREAM):
            pushed_fwd.append((frame, direction))

        fwd.push_frame = _capture_fwd  # type: ignore[method-assign]
        fwd.record({"type": "tts.start", "utterance_id": "u-stale"})
        assert len(fwd._pending) == 1
        cf = CancelFrame()
        await fwd.process_frame(cf, FrameDirection.DOWNSTREAM)
        assert fwd._pending == []
        assert len(pushed_fwd) == 1
        assert pushed_fwd[0][0] is cf
        assert not any(isinstance(f, OutputTransportMessageUrgentFrame) for f, _ in pushed_fwd)

        # 1b. BotSpeechMonitor + BotSpeechTap + AcousticBargeIn reset on CancelFrame.
        mon = ws_mod.BotSpeechMonitor()
        tap = ws_mod.BotSpeechTap(mon)
        bi = ws_mod.AcousticBargeIn(mon, fast_dt_frames=4, fast_dt_min_rms=3000.0)
        pushed_tap = []
        pushed_bi = []

        async def _cap_tap(frame, direction=FrameDirection.DOWNSTREAM):
            pushed_tap.append((frame, direction))

        async def _cap_bi(frame, direction=FrameDirection.DOWNSTREAM):
            pushed_bi.append((frame, direction))

        tap.push_frame = _cap_tap  # type: ignore[method-assign]
        bi.push_frame = _cap_bi  # type: ignore[method-assign]

        mon.on_frame(TTSStartedFrame())
        assert mon.speaking is True
        bi._dt_streak = 3
        bi._dt_misses = 1
        cf_bi = CancelFrame()
        await bi.process_frame(cf_bi, FrameDirection.DOWNSTREAM)
        assert mon.speaking is False
        assert bi._dt_streak == 0
        assert bi._dt_misses == 0
        assert pushed_bi == [(cf_bi, FrameDirection.DOWNSTREAM)]

        # Upstream CancelFrame through BotSpeechTap clears speaking state too.
        mon.speaking = True
        cf_up = CancelFrame()
        await tap.process_frame(cf_up, FrameDirection.UPSTREAM)
        assert mon.speaking is False
        assert pushed_tap == [(cf_up, FrameDirection.UPSTREAM)]

        # 2. reset_vad_processor resets controller even if analyzer model.reset_states raises.
        class _BoomModel:
            def reset_states(self):
                raise RuntimeError("onnx-boom")

        class _FakeAnalyzer:
            _vad_buffer = b"abc"
            _vad_state = VADState.SPEAKING
            _vad_starting_count = 2
            _vad_stopping_count = 1
            _prev_volume = 0.8
            _model = _BoomModel()
            _executor = None

        class _FakeCtrl:
            _vad_analyzer = _FakeAnalyzer()
            _vad_state = VADState.SPEAKING
            _speech_activity_time = 12.3
            _last_audio_time = 0.0

        class _FakeVad:
            _vad_controller = _FakeCtrl()

        vad = _FakeVad()
        try:
            await ws_mod.reset_vad_processor(vad)
            assert False, "expected RuntimeError from _BoomModel.reset_states"
        except RuntimeError as exc:
            assert "onnx-boom" in str(exc)
        assert vad._vad_controller._vad_state == VADState.QUIET
        assert vad._vad_controller._speech_activity_time == 0
        assert vad._vad_controller._last_audio_time > 0.0

        # 3. _on_disconnect isolates per-component errors and still finishes remaining resets.
        transport = ws_mod.build_ws_transport(host="127.0.0.1", port=0)
        procs = ws_mod.build_ws_processors(transport=transport, mode="pipecat", use_real_local=False)
        stub_llm = next(p for p in procs if type(p).__name__ == "StubLLM")
        stub_tts = next(p for p in procs if type(p).__name__ == "StubTTS")
        fwd_proc = next(p for p in procs if type(p).__name__ == "SpeakStateForwarder")
        ser = transport._params.serializer
        assert isinstance(ser, ws_mod.RawPcmSpeakSerializer)

        # Mutate session state that must be cleaned up despite StubLLM.reset raising.
        stub_tts.speaking = True
        fwd_proc.record({"type": "tts.start", "utterance_id": "u-disc"})
        ser.input_sample_rate = 8000
        ser.output_sample_rate = 8000
        ser._pending_bargein_ids.append("b-disc")
        ser._pending_mode = "whisper_loop"

        def _boom_llm_reset(cut_below_id: int = 0) -> None:
            raise RuntimeError("llm-reset-boom")

        stub_llm.reset = _boom_llm_reset  # type: ignore[method-assign]
        pushed_in = []

        async def _cap_in(frame, direction=FrameDirection.DOWNSTREAM):
            pushed_in.append((frame, direction))

        transport.input().push_frame = _cap_in  # type: ignore[method-assign]

        try:
            await transport._vs_disconnect_cb()  # type: ignore[attr-defined]
            assert False, "expected RuntimeError from StubLLM.reset"
        except RuntimeError as exc:
            assert "llm-reset-boom" in str(exc)

        # Every downstream cleanup step still ran!
        assert stub_tts.speaking is False
        assert fwd_proc._pending == []
        assert ser.input_sample_rate == 16000
        assert ser.output_sample_rate == 16000
        assert ser._pending_bargein_ids == []
        assert ser._pending_mode is None
        assert len(pushed_in) == 1
        assert isinstance(pushed_in[0][0], InterruptionFrame)
        assert pushed_in[0][0].metadata.get("source") == "disconnect"

        # 4. Deeply nested JSON does not crash RawPcmSpeakSerializer.deserialize().
        deep = "[" * 5000 + "]" * 5000
        assert await ser.deserialize(deep) is None

    asyncio.run(_run())


def test_serializer_session_epoch_drops_stale_pre_disconnect_frames():
    """Frames created before reset_session() must not serialize onto a reconnected socket."""

    async def _run():
        ser = RawPcmSpeakSerializer()
        interruption_callbacks = 0

        def _on_inter():
            nonlocal interruption_callbacks
            interruption_callbacks += 1

        ser.on_interruption = _on_inter

        # Session epoch 0: deserialize barge-in, mode_switch, and wire.config frames
        barge_f = await ser.deserialize(json.dumps({"type": "bargein", "id": "bi-pre-drop-595"}))
        mode_f = await ser.deserialize(json.dumps({"type": "pipeline.mode", "mode": "whisper_loop"}))
        wire_f = await ser.deserialize(json.dumps({"type": "wire.config", "sample_rate": 8000}))
        assert barge_f is not None and mode_f is not None and wire_f is not None

        # Client disconnects -> reset_session() increments _session_epoch
        ser.reset_session()

        # Stale epoch-0 frames reaching serialize() on epoch-1 socket must be dropped silently
        assert await ser.serialize(barge_f) is None
        assert await ser.serialize(mode_f) is None
        assert await ser.serialize(wire_f) is None
        assert interruption_callbacks == 0

        # Fresh epoch-1 frames serialize normally
        fresh_barge = await ser.deserialize(json.dumps({"type": "bargein", "id": "bi-fresh-595"}))
        assert fresh_barge is not None
        out = await ser.serialize(fresh_barge)
        assert out is not None and json.loads(out) == {"type": "interrupted", "id": "bi-fresh-595"}
        assert interruption_callbacks == 1

    asyncio.run(_run())


def test_cycle610_forwarder_session_epoch_and_wire_config_default_noop():
    """Cycle 610: SpeakStateForwarder stamps session_epoch on urgent frames and wire.config
    treats default output_sample_rate=None at pipeline_sample_rate as a no-op."""
    from pipecat.frames.frames import ClientConnectedFrame, Frame, OutputTransportMessageUrgentFrame
    from pipecat.processors.frame_processor import FrameDirection
    from ws_server import SpeakStateForwarder, build_ws_processors, build_ws_transport

    async def _run():
        # 1. Default output_sample_rate=None at 16 kHz must not fire on_wire_config on 16 kHz no-op.
        ser = RawPcmSpeakSerializer(input_sample_rate=16000)
        wire_changes: list[int] = []
        ser.on_wire_config = wire_changes.append

        noop_frame = await ser.deserialize(json.dumps({"type": "wire.config", "sample_rate": 16000}))
        assert noop_frame is not None
        assert wire_changes == []

        change_frame = await ser.deserialize(json.dumps({"type": "wire.config", "sample_rate": 8000}))
        assert change_frame is not None
        assert wire_changes == [8000]

        # 2. SpeakStateForwarder stamps session_epoch so pre-disconnect Speak State frames
        #    queued in transport.output() are dropped by serialize() after reset_session().
        transport = build_ws_transport(host="127.0.0.1", port=0)
        t_ser = transport._params.serializer
        assert isinstance(t_ser, RawPcmSpeakSerializer)
        procs = build_ws_processors(transport=transport, mode="pipecat", use_real_local=False)
        fwd = next(p for p in procs if isinstance(p, SpeakStateForwarder))

        captured: list[Frame] = []

        async def _capture(frame: Frame, direction: FrameDirection = FrameDirection.DOWNSTREAM):
            captured.append(frame)

        fwd.push_frame = _capture  # type: ignore[method-assign]
        fwd.record({"type": "pipeline.mode", "mode": "pipecat"})
        fwd.record({"type": "stt.final", "text": "pre-disconnect", "latency_ms": 12})
        await fwd._flush()
        assert len(captured) == 2
        assert all(f.metadata.get("session_epoch") == 0 for f in captured)

        # Disconnect bumps session_epoch -> stale epoch-0 Speak State frames drop in serialize().
        t_ser.reset_session()
        assert await t_ser.serialize(captured[0]) is None
        assert await t_ser.serialize(captured[1]) is None

        # Reconnect ClientConnectedFrame re-announces pipeline.mode with epoch 1 -> serializes cleanly.
        captured.clear()
        await fwd.process_frame(ClientConnectedFrame(), FrameDirection.DOWNSTREAM)
        mode_frames = [
            f for f in captured
            if isinstance(f, OutputTransportMessageUrgentFrame)
            and isinstance(f.message, dict)
            and f.message.get("type") == "pipeline.mode"
        ]
        assert len(mode_frames) == 1
        assert mode_frames[0].metadata.get("session_epoch") == 1
        serialized = await t_ser.serialize(mode_frames[0])
        assert serialized is not None and json.loads(serialized) == {"type": "pipeline.mode", "mode": "pipecat"}

    asyncio.run(_run())


def test_cycle614_end_frame_clears_bot_speech_monitor_and_acoustic_bargein():
    """EndFrame must clear BotSpeechMonitor speaking state, advance _cut_below_id,
    reset AcousticBargeIn double-talk streak, and honor vs_turn_src_id precedence."""
    from pipecat.frames.frames import EndFrame, TTSStartedFrame
    from pipecat.processors.frame_processor import FrameDirection
    from ws_server import AcousticBargeIn, BotSpeechMonitor, BotSpeechTap

    async def _run():
        mon = BotSpeechMonitor()
        tap = BotSpeechTap(mon)
        abi = AcousticBargeIn(mon, fast_dt_frames=2, fast_dt_min_rms=1000.0)
        pushed = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        tap.push_frame = _capture  # type: ignore[method-assign]
        abi.push_frame = _capture  # type: ignore[method-assign]

        await tap.process_frame(TTSStartedFrame(), FrameDirection.DOWNSTREAM)
        assert mon.speaking is True
        abi._dt_streak = 1
        abi._dt_consec_hits = 1

        end = EndFrame()
        await abi.process_frame(end, FrameDirection.DOWNSTREAM)
        assert mon.speaking is False
        assert mon._cut_below_id >= end.id
        assert abi._dt_streak == 0
        assert abi._dt_consec_hits == 0

        # A frame whose vs_turn_src_id >= _cut_below_id is NOT stale even if its own id < _cut_below_id.
        fresh = TTSStartedFrame()
        fresh.id = 1
        fresh.metadata["vs_turn_src_id"] = end.id + 10
        assert mon._is_stale(fresh) is False

    asyncio.run(_run())


def test_cycle618_speak_state_forwarder_end_frame_clears_pending():
    """EndFrame must clear SpeakStateForwarder._pending without flushing stale events."""
    from pipecat.frames.frames import EndFrame, OutputTransportMessageUrgentFrame
    from pipecat.processors.frame_processor import FrameDirection
    from ws_server import SpeakStateForwarder

    async def _run():
        fwd = SpeakStateForwarder()
        pushed = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        fwd.push_frame = _capture  # type: ignore[method-assign]
        fwd.record({"type": "pipeline.mode", "mode": "pipecat"})
        fwd.record({"type": "stt.partial", "text": "stale-before-end", "latency_ms": 5})
        assert len(fwd._pending) == 2

        end = EndFrame()
        await fwd.process_frame(end, FrameDirection.DOWNSTREAM)
        assert fwd._pending == []
        assert pushed == [end]
        assert not any(isinstance(f, OutputTransportMessageUrgentFrame) for f in pushed)
        # Latest pipeline.mode stays cached for future reconnects
        assert fwd._last_mode_event == {"type": "pipeline.mode", "mode": "pipecat"}

    asyncio.run(_run())


def test_cycle618_acoustic_bargein_stamps_session_epoch_and_audio_out_cuts_on_cancel_end(monkeypatch):
    """AcousticBargeIn must stamp session_epoch on both VAD and fast_dt InterruptionFrames
    so stale pre-disconnect acoustic barge-ins drop in RawPcmSpeakSerializer.serialize(),
    and AudioFrameOut._on_frame must cut PlaybackRef on CancelFrame and EndFrame."""
    import pytest
    from pipecat.frames.frames import (
        CancelFrame,
        EndFrame,
        InputAudioRawFrame,
        InterruptionFrame,
        TTSStartedFrame,
        VADUserStartedSpeakingFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection
    from ws_server import (
        AcousticBargeIn,
        BotSpeechMonitor,
        RawPcmSpeakSerializer,
        build_ws_processors,
        build_ws_transport,
    )

    with pytest.raises(TypeError, match="get_session_epoch"):
        AcousticBargeIn(BotSpeechMonitor(), get_session_epoch="bad")  # type: ignore[arg-type]

    async def _run():
        ser = RawPcmSpeakSerializer()
        mon = BotSpeechMonitor()
        abi = AcousticBargeIn(
            mon,
            fast_dt_frames=2,
            fast_dt_min_rms=1000.0,
            get_session_epoch=lambda: ser._session_epoch,
        )
        pushed = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        abi.push_frame = _capture  # type: ignore[method-assign]

        # Path 1: VADUserStartedSpeakingFrame during epoch 0
        mon.on_frame(TTSStartedFrame())
        await abi.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
        vad_inter = next(f for f in pushed if isinstance(f, InterruptionFrame))
        assert vad_inter.metadata.get("source") == "acoustic"
        assert vad_inter.metadata.get("session_epoch") == 0

        # Path 2: fast_dt_frames during epoch 0
        pushed.clear()
        mon.on_frame(TTSStartedFrame())
        for _ in range(2):
            fr = InputAudioRawFrame(audio=b"\x00\x00" * 160, sample_rate=16000, num_channels=1)
            fr.metadata["vs_dt_rms"] = 2000.0
            await abi.process_frame(fr, FrameDirection.DOWNSTREAM)
        dt_inter = next(f for f in pushed if isinstance(f, InterruptionFrame))
        assert dt_inter.metadata.get("source") == "acoustic"
        assert dt_inter.metadata.get("trigger") == "dt_fast"
        assert dt_inter.metadata.get("session_epoch") == 0

        # Client disconnects -> epoch bumps to 1; both stale epoch-0 acoustic frames drop
        # before invoking on_interruption() or emitting wire JSON.
        inter_cb_calls = []
        ser.on_interruption = lambda: inter_cb_calls.append(1)
        ser.reset_session()
        assert await ser.serialize(vad_inter) is None
        assert await ser.serialize(dt_inter) is None
        assert inter_cb_calls == []

        # Fresh epoch-1 acoustic barge-in serializes cleanly and fires on_interruption()
        pushed.clear()
        mon.on_frame(TTSStartedFrame())
        await abi.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
        fresh_inter = next(f for f in pushed if isinstance(f, InterruptionFrame))
        assert fresh_inter.metadata.get("session_epoch") == 1
        wire = await ser.serialize(fresh_inter)
        assert wire is not None and json.loads(wire) == {"type": "interrupted", "source": "acoustic"}
        assert inter_cb_calls == [1]

        # Wired build_ws_processors: AcousticBargeIn gets serializer epoch and AudioFrameOut cuts on Cancel/End
        monkeypatch.setenv("VS_VAD", "silero")
        monkeypatch.setenv("VS_WHISPER_STT", "stub")
        monkeypatch.setenv("VS_WHISPER_LLM", "stub")
        monkeypatch.setenv("VS_WHISPER_TTS", "stub")
        transport = build_ws_transport(host="127.0.0.1", port=0)
        procs = build_ws_processors(
            transport=transport, mode="pipecat", use_real_local=True, hands_free=True
        )
        wired_abi = next(p for p in procs if isinstance(p, AcousticBargeIn))
        assert wired_abi._get_session_epoch is not None
        assert wired_abi._get_session_epoch() == 0
        ec = next(p for p in procs if type(p).__name__ == "EchoCancelIn")
        aout = next(p for p in procs if type(p).__name__ == "AudioFrameOut")
        ec.ref.clock = lambda: 1000.0
        ec.ref.write(b"\x10\x00" * 320, 16000)
        assert len(ec.ref.segs) == 1
        aout._on_frame(CancelFrame())
        assert ec.ref.segs == [] and ec.ref.cut_active is True
        ec.ref.write(b"\x10\x00" * 320, 16000)
        assert len(ec.ref.segs) == 1
        aout._on_frame(EndFrame())
        assert ec.ref.segs == [] and ec.ref.cut_active is True

    asyncio.run(_run())


def test_speak_state_forwarder_overflow_preserves_mode_and_snapshots_events():
    from ws_server import SpeakStateForwarder, _MAX_PENDING_SPEAK_EVENTS

    fwd = SpeakStateForwarder()
    mode_ev = {"type": "pipeline.mode", "mode": "pipecat"}
    fwd.record(mode_ev)
    # Mutating caller dict after record() must not corrupt queued event or _last_mode_event
    mode_ev["mode"] = "corrupted"
    assert fwd._pending[0]["mode"] == "pipecat"
    assert fwd._last_mode_event is not None and fwd._last_mode_event["mode"] == "pipecat"

    # Overflowing _MAX_PENDING_SPEAK_EVENTS must evict oldest non-mode events, keeping pipeline.mode
    for i in range(_MAX_PENDING_SPEAK_EVENTS + 5):
        fwd.record({"type": "tts.chunk_played", "seq": i})

    assert len(fwd._pending) == _MAX_PENDING_SPEAK_EVENTS
    assert fwd.dropped_overflow == 6
    assert fwd._pending[0] == {"type": "pipeline.mode", "mode": "pipecat"}
    assert fwd._pending[-1]["seq"] == _MAX_PENDING_SPEAK_EVENTS + 4


def test_cycle642_ws_server_resample_clock_and_forwarder_direction_guards():
    from pipecat.frames.frames import ClientConnectedFrame, OutputTransportMessageUrgentFrame
    from pipecat.processors.frame_processor import FrameDirection
    from ws_server import BotSpeechMonitor, SpeakStateForwarder, resample_pcm16_mono

    # Extreme upsample ratio must be bounded and return b"" rather than OOMing or raising
    pcm = b"\x01\x00" * 16
    assert resample_pcm16_mono(pcm, 1, 10**9) == b""

    # BotSpeechMonitor must reject non-callable clock eagerly
    for bad_clock in (None, 123, "monotonic"):
        try:
            BotSpeechMonitor(clock=bad_clock)  # type: ignore[arg-type]
            raise AssertionError(f"expected TypeError for clock={bad_clock!r}")
        except TypeError:
            pass

    # SpeakStateForwarder must only re-announce pipeline.mode on DOWNSTREAM ClientConnectedFrame
    async def _run():
        fwd = SpeakStateForwarder()
        fwd.record({"type": "pipeline.mode", "mode": "pipecat"})
        fwd.drop_pending()
        pushed: list[tuple[object, FrameDirection]] = []

        async def _capture(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append((frame, direction))

        fwd.push_frame = _capture  # type: ignore[method-assign]
        await fwd.process_frame(ClientConnectedFrame(), FrameDirection.UPSTREAM)
        assert not any(isinstance(f, OutputTransportMessageUrgentFrame) for f, _ in pushed)

        pushed.clear()
        await fwd.process_frame(ClientConnectedFrame(), FrameDirection.DOWNSTREAM)
        msgs = [f.message for f, _ in pushed if isinstance(f, OutputTransportMessageUrgentFrame)]
        assert msgs == [{"type": "pipeline.mode", "mode": "pipecat"}]

    asyncio.run(_run())

def test_cycle676_ws_server_lifecycle_callback_and_validation_guards(monkeypatch):
    import ws_server
    from pipecat.frames.frames import (
        InterruptionFrame,
        OutputAudioRawFrame,
        TTSStartedFrame,
        VADUserStartedSpeakingFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection
    from ws_server import (
        AcousticBargeIn,
        BotSpeechMonitor,
        RawPcmSpeakSerializer,
        SpeakStateForwarder,
        apply_hands_free_echo_defaults,
        build_ws_transport,
    )

    # 1. _safe_clock must survive arbitrary RuntimeError from a custom clock
    def _boom_clock():
        raise RuntimeError("clock broke")

    mon = BotSpeechMonitor(clock=_boom_clock)
    assert mon.on_frame(TTSStartedFrame()) is True
    mon.on_wire_audio_out(640, 16000)
    assert mon.speaking is True

    # 2. build_ws_transport strips whitespace around host
    transport = build_ws_transport(host="  127.0.0.1  ", port=0)
    assert transport._host == "127.0.0.1"

    # 3. apply_hands_free_echo_defaults rejects non-mapping env cleanly
    for bad_env in ("not-a-dict", 123, ["a"]):
        try:
            apply_hands_free_echo_defaults(bad_env)  # type: ignore[arg-type]
            raise AssertionError(f"expected TypeError for env={bad_env!r}")
        except TypeError:
            pass

    # 4. RawPcmSpeakSerializer tolerates non-callable callback attributes without TypeError
    async def _run_serializer_and_epoch_guards():
        ser = RawPcmSpeakSerializer(input_sample_rate=16000, output_sample_rate=16000)
        ser.on_audio_out = "not-callable"  # type: ignore[assignment]
        ser.on_interruption = 123  # type: ignore[assignment]
        ser.on_wire_config = []  # type: ignore[assignment]
        ser.get_mode = {}  # type: ignore[assignment]

        out = await ser.serialize(OutputAudioRawFrame(audio=b"\x01\x00" * 8, sample_rate=16000, num_channels=1))
        assert out == b"\x01\x00" * 8
        inter_json = await ser.serialize(InterruptionFrame())
        assert isinstance(inter_json, str) and '"interrupted"' in inter_json
        mode_frame = await ser.deserialize('{"type": "pipeline.mode", "mode": "whisper_loop"}')
        assert isinstance(mode_frame, InterruptionFrame)
        wire_frame = await ser.deserialize('{"type": "wire.config", "sample_rate": 8000}')
        assert wire_frame is not None

        # 5. Failing get_session_epoch must not crash SpeakStateForwarder or AcousticBargeIn
        def _bad_epoch():
            raise RuntimeError("epoch unavailable")

        fwd = SpeakStateForwarder(get_session_epoch=_bad_epoch)
        msg_frame = fwd._make_msg_frame({"type": "pipeline.mode", "mode": "pipecat"})
        assert "session_epoch" not in msg_frame.metadata

        mon2 = BotSpeechMonitor()
        mon2.speaking = True
        bi = AcousticBargeIn(mon2, get_session_epoch=_bad_epoch)
        pushed = []

        async def _cap(frame, direction=FrameDirection.DOWNSTREAM):
            pushed.append(frame)

        bi.push_frame = _cap  # type: ignore[method-assign]
        await bi.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
        assert bi.bargeins == 1
        assert any(isinstance(f, InterruptionFrame) and "session_epoch" not in f.metadata for f in pushed)

    asyncio.run(_run_serializer_and_epoch_guards())

    # 6. run_ws_server validates host/port/mode/wire_sample_rate BEFORE preloading local models
    preload_called = []
    monkeypatch.setattr(ws_server, "preload_ws_local_models", lambda **kw: preload_called.append(kw))

    for bad_kwargs in (
        {"host": "   "},
        {"port": -1},
        {"port": 70000},
        {"port": True},
        {"mode": "bogus"},
        {"wire_sample_rate": 0},
        {"wire_sample_rate": False},
    ):
        try:
            asyncio.run(ws_server.run_ws_server(use_real_local=True, preload=True, **bad_kwargs))
            raise AssertionError(f"expected ValueError for {bad_kwargs!r}")
        except ValueError:
            pass
    assert preload_called == []


def test_cycle686_ws_interruption_clears_monitor_and_forwarder_guards(monkeypatch):
    """Cycle 686:
    1. build_ws_processors(use_real_local=True) wires ser.on_interruption to clear
       BotSpeechMonitor.speaking in both EchoCancelIn and non-EchoCancelIn branches so
       late wire audio chunks serialized before InterruptionFrame cannot leave speaking=True.
    2. SpeakStateForwarder.record() guards callable(self._emit) against mutated callbacks.
    3. SpeakStateForwarder._flush() requeues the popped event on CancelledError instead of dropping it.
    """
    import asyncio
    import sys
    import types
    from pipecat.frames.frames import (
        InterruptionFrame,
        OutputAudioRawFrame,
        OutputTransportMessageUrgentFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
    import ws_server
    from ws_server import (
        AcousticBargeIn,
        RawPcmSpeakSerializer,
        SpeakStateForwarder,
        build_ws_processors,
        build_ws_transport,
    )

    class _DummyRef:
        def __init__(self):
            self.cuts = 0
            self.writes = 0

        def write(self, _raw: bytes, _sr: int) -> None:
            self.writes += 1

        def cut(self) -> None:
            self.cuts += 1

    class AudioFrameIn(FrameProcessor):
        pass

    class EchoCancelIn(FrameProcessor):
        def __init__(self):
            super().__init__()
            self.ref = _DummyRef()

    class VADProcessor(FrameProcessor):
        pass

    class AudioFrameOut(FrameProcessor):
        def __init__(self):
            super().__init__()
            self._on_frame = None

    class SpeakStateBridge(FrameProcessor):
        pass

    async def _run():
        # 1a. Real-local branch WITH EchoCancelIn: InterruptionFrame cuts ref AND clears monitor.speaking
        ec_holder: list[EchoCancelIn] = []

        def _fake_build_with_ec(emit=None, mode="whisper_loop"):
            ec = EchoCancelIn()
            ec_holder.append(ec)
            return [AudioFrameIn(), ec, VADProcessor(), SpeakStateBridge(), AudioFrameOut()]

        fake_loop = types.ModuleType("loop")
        fake_loop.build_processors = _fake_build_with_ec  # type: ignore[attr-defined]
        monkeypatch.setitem(sys.modules, "loop", fake_loop)

        t1 = build_ws_transport(host="127.0.0.1", port=0)
        procs1 = build_ws_processors(t1, mode="pipecat", use_real_local=True, acoustic_bargein=True)
        ser1 = t1._params.serializer
        assert isinstance(ser1, RawPcmSpeakSerializer)
        bi1 = next(p for p in procs1 if isinstance(p, AcousticBargeIn))
        mon1 = bi1.monitor

        await ser1.serialize(OutputAudioRawFrame(audio=b"\x01\x00" * 160, sample_rate=16000, num_channels=1))
        assert mon1.speaking is True
        assert ec_holder[0].ref.writes == 1

        inter_json = await ser1.serialize(InterruptionFrame())
        assert isinstance(inter_json, str) and '"interrupted"' in inter_json
        assert ec_holder[0].ref.cuts == 1
        assert mon1.speaking is False

        # 1b. Real-local branch WITHOUT EchoCancelIn: InterruptionFrame still clears monitor.speaking
        def _fake_build_no_ec(emit=None, mode="whisper_loop"):
            return [AudioFrameIn(), VADProcessor(), SpeakStateBridge(), AudioFrameOut()]

        fake_loop.build_processors = _fake_build_no_ec  # type: ignore[attr-defined]
        t2 = build_ws_transport(host="127.0.0.1", port=0)
        procs2 = build_ws_processors(t2, mode="pipecat", use_real_local=True, acoustic_bargein=True)
        ser2 = t2._params.serializer
        assert isinstance(ser2, RawPcmSpeakSerializer)
        bi2 = next(p for p in procs2 if isinstance(p, AcousticBargeIn))
        mon2 = bi2.monitor

        await ser2.serialize(OutputAudioRawFrame(audio=b"\x01\x00" * 160, sample_rate=16000, num_channels=1))
        assert mon2.speaking is True

        inter_json2 = await ser2.serialize(InterruptionFrame())
        assert isinstance(inter_json2, str) and '"interrupted"' in inter_json2
        assert mon2.speaking is False

        # 2. SpeakStateForwarder.record() tolerates mutated non-callable _emit
        fwd = SpeakStateForwarder()
        fwd._emit = "not-callable"  # type: ignore[assignment]
        fwd.record({"type": "stt.final", "text": "hello"})
        fwd.record({"type": "tts.start", "utterance_id": "u1"})
        assert len(fwd._pending) == 2

        # 3. SpeakStateForwarder._flush() requeues popped event on CancelledError
        pushed: list[dict] = []
        cancel_once = {"armed": True}

        async def _flaky_push(frame, direction=FrameDirection.DOWNSTREAM):
            if cancel_once["armed"]:
                cancel_once["armed"] = False
                raise asyncio.CancelledError()
            if isinstance(frame, OutputTransportMessageUrgentFrame):
                pushed.append(frame.message)

        fwd.push_frame = _flaky_push  # type: ignore[method-assign]
        try:
            await fwd._flush()
            raise AssertionError("expected CancelledError")
        except asyncio.CancelledError:
            pass
        assert [ev["type"] for ev in fwd._pending] == ["stt.final", "tts.start"]

        await fwd._flush()
        assert [ev["type"] for ev in pushed] == ["stt.final", "tts.start"]
        assert fwd._pending == []

    asyncio.run(_run())


def test_cycle712_serializer_bounds_and_callback_isolation():
    """Cycle 712: RawPcmSpeakSerializer enforces inbound wire bounds and isolates throwing hooks,
    and SpeakStateForwarder.record() isolates throwing or mutating _emit callbacks."""
    import ws_server as ws_mod

    async def _run():
        ser = RawPcmSpeakSerializer(input_sample_rate=16000, output_sample_rate=16000)

        # 1. Oversized inbound binary PCM and JSON payloads are rejected before resampling/parsing
        assert await ser.deserialize(b"\x01\x00" * ((ws_mod._MAX_INBOUND_PCM_BYTES // 2) + 1)) is None
        exact_pcm = await ser.deserialize(b"\x01\x00" * 160)
        assert isinstance(exact_pcm, InputAudioRawFrame)
        assert await ser.deserialize("{" + (" " * ws_mod._MAX_INBOUND_JSON_CHARS) + "}") is None

        # 2. Text payload length bound and user_id/timestamp fallback on oversized fields
        too_long = json.dumps({"type": "text", "text": "a" * (ws_mod._MAX_TEXT_CHARS + 1)})
        assert await ser.deserialize(too_long) is None
        ok_txt = await ser.deserialize(
            json.dumps(
                {
                    "type": "text",
                    "text": "hello bounded",
                    "user_id": "u" * (ws_mod._MAX_USER_ID_CHARS + 10),
                    "timestamp": "t" * (ws_mod._MAX_TIMESTAMP_CHARS + 10),
                }
            )
        )
        assert isinstance(ok_txt, TranscriptionFrame)
        assert ok_txt.text == "hello bounded"
        assert ok_txt.user_id == "ws-user"
        assert len(ok_txt.timestamp) <= ws_mod._MAX_TIMESTAMP_CHARS

        # 3. Oversized bargein id still fires instant InterruptionFrame without bloating pending IDs
        huge_bid = "b" * (ws_mod._MAX_BARGEIN_ID_CHARS + 5)
        inter_huge = await ser.deserialize(json.dumps({"type": "bargein", "id": huge_bid}))
        assert isinstance(inter_huge, InterruptionFrame)
        assert inter_huge.metadata.get("bargein_id") == ""
        assert ser._pending_bargein_ids == []

        # 4. Throwing hooks do not drop outbound PCM, barge-in ack, wire.config ack, or mode switch
        def _boom(*_args, **_kwargs):
            raise RuntimeError("hostile hook")

        ser.on_audio_out = _boom
        ser.on_interruption = _boom
        ser.on_wire_config = _boom
        ser.get_mode = _boom

        out_pcm = await ser.serialize(
            OutputAudioRawFrame(audio=b"\x01\x00" * 160, sample_rate=16000, num_channels=1)
        )
        assert isinstance(out_pcm, bytes) and len(out_pcm) == 320

        out_inter = await ser.serialize(InterruptionFrame())
        assert isinstance(out_inter, str) and json.loads(out_inter)["type"] == "interrupted"

        wire_ack = await ser.deserialize(json.dumps({"type": "wire.config", "sample_rate": 8000}))
        assert isinstance(wire_ack, OutputTransportMessageUrgentFrame)
        assert wire_ack.message == {"type": "wire.config", "sample_rate": 8000}

        mode_inter = await ser.deserialize(json.dumps({"type": "pipeline.mode", "mode": "whisper_loop"}))
        assert isinstance(mode_inter, InterruptionFrame)
        assert mode_inter.metadata.get("mode") == "whisper_loop"

        # 5. SpeakStateForwarder.record() isolates throwing & mutating _emit callbacks
        def _mutating_throwing_emit(ev: dict) -> None:
            ev["type"] = "corrupted"
            ev["mode"] = "corrupted"
            raise RuntimeError("emit failed")

        fwd = ws_mod.SpeakStateForwarder(emit=_mutating_throwing_emit)
        fwd.record({"type": "pipeline.mode", "mode": "pipecat"})
        assert fwd._last_mode_event == {"type": "pipeline.mode", "mode": "pipecat"}
        assert fwd._pending == [{"type": "pipeline.mode", "mode": "pipecat"}]

    asyncio.run(_run())


def test_cycle717_ws_server_defaults_playback_bounds_and_reset_isolation():
    """Cycle 717: HANDS_FREE_ECHO_DEFAULTS is immutable, BotSpeechMonitor clamps runaway
    playback durations/lookahead, and reset_vad_processor isolates volume_tracker failures
    so model.reset_states() and window counters still reset."""
    import ws_server as ws_mod
    from pipecat.audio.vad.vad_analyzer import VADState

    # 1. HANDS_FREE_ECHO_DEFAULTS is read-only
    try:
        ws_mod.HANDS_FREE_ECHO_DEFAULTS["VS_ECHO_GUARD"] = "corrupted"  # type: ignore[index]
        raise AssertionError("expected TypeError mutating HANDS_FREE_ECHO_DEFAULTS")
    except TypeError:
        pass

    # 2. BotSpeechMonitor clamps runaway audio durations and lookahead window
    now = [100.0]
    mon = ws_mod.BotSpeechMonitor(clock=lambda: now[0])
    huge_frame = OutputAudioRawFrame(audio=b"\x00\x01" * 500_000, sample_rate=1, num_channels=1)
    assert mon.on_frame(huge_frame) is True
    assert mon._play_end <= now[0] + ws_mod._MAX_PLAY_DURATION_S + 1e-6
    for _ in range(10):
        mon.on_frame(huge_frame)
    assert mon._play_end <= now[0] + ws_mod._MAX_PLAY_AHEAD_S + 1e-6
    mon.speaking = False
    mon.on_wire_audio_out(10**9, sample_rate=1)
    assert mon._play_end <= now[0] + ws_mod._MAX_PLAY_AHEAD_S + 1e-6
    now[0] += ws_mod._MAX_PLAY_AHEAD_S + 1.0
    assert mon.speaking is False

    # 3. reset_vad_processor isolates volume_tracker.reset() failure so model & counters still reset
    async def _run():
        model_reset_calls = 0

        class _BoomVolTracker:
            def reset(self):
                raise RuntimeError("vt-boom")

        class _GoodModel:
            def reset_states(self):
                nonlocal model_reset_calls
                model_reset_calls += 1

        class _FakeAna:
            _vad_buffer = b"abc"
            _vad_state = VADState.SPEAKING
            _vad_starting_count = 3
            _vad_stopping_count = 2
            _prev_volume = 0.9
            _volume_tracker = _BoomVolTracker()
            _model = _GoodModel()
            _windows_since_reset = 42
            _low_confidence_windows = 7
            _executor = None

        class _FakeCtrl:
            _vad_analyzer = _FakeAna()
            _vad_state = VADState.SPEAKING
            _speech_activity_time = 9.0
            _last_audio_time = 0.0

        class _FakeVad:
            _vad_controller = _FakeCtrl()

        vad = _FakeVad()
        try:
            await ws_mod.reset_vad_processor(vad)
            raise AssertionError("expected RuntimeError from _BoomVolTracker.reset")
        except RuntimeError as exc:
            assert "vt-boom" in str(exc)

        assert model_reset_calls == 1
        assert vad._vad_controller._vad_analyzer._windows_since_reset == 0
        assert vad._vad_controller._vad_analyzer._low_confidence_windows == 0
        assert vad._vad_controller._vad_state == VADState.QUIET

    asyncio.run(_run())


def test_cycle725_pipeline_and_ws_server_turn_src_epoch_and_control_char_guards():
    """Cycle 725: StubLLM/StubTTS/BotSpeechMonitor handle MappingProxyType metadata,
    reject oversized frame IDs (> sys.maxsize), and drop untagged missing-fid frames after
    interruption; RawPcmSpeakSerializer rejects malformed session_epoch and control-char IDs."""
    from types import MappingProxyType
    from pipecat.frames.frames import (
        InterruptionFrame,
        OutputTransportMessageUrgentFrame,
        TextFrame,
        TranscriptionFrame,
        TTSStartedFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection
    import pipeline as pipe_mod
    import ws_server as ws_mod

    # 1. StubLLM & StubTTS: MappingProxyType metadata + >sys.maxsize frame id rejection
    async def _run_pipeline_checks():
        assert pipe_mod._valid_frame_id(sys.maxsize) == sys.maxsize
        assert pipe_mod._valid_frame_id(sys.maxsize + 1) is None

        llm = pipe_mod.StubLLM()
        tts = pipe_mod.StubTTS()
        llm_out: list = []
        tts_out: list = []

        async def _llm_push(frame, direction=FrameDirection.DOWNSTREAM):
            llm_out.append(frame)

        async def _tts_push(frame, direction=FrameDirection.DOWNSTREAM):
            tts_out.append(frame)

        llm.push_frame = _llm_push  # type: ignore[method-assign]
        tts.push_frame = _tts_push  # type: ignore[method-assign]

        llm.reset(100)
        tts.reset(100)

        # MappingProxyType with stale vs_turn_src_id=50 (even though frame.id > 100)
        stale_map_frame = TextFrame(text="old reply")
        stale_map_frame.id = 200
        stale_map_frame.metadata = MappingProxyType({pipe_mod.TURN_SRC_KEY: 50})
        await llm.process_frame(stale_map_frame, FrameDirection.DOWNSTREAM)
        await tts.process_frame(stale_map_frame, FrameDirection.DOWNSTREAM)
        assert llm.dropped_turns == 1
        assert tts.dropped_replies == 1
        assert tts.speaking is False

        # Oversized frame.id (> sys.maxsize) without valid turn_src is treated as invalid fid -> dropped
        huge_frame = TextFrame(text="huge id")
        huge_frame.id = sys.maxsize + 99
        await llm.process_frame(huge_frame, FrameDirection.DOWNSTREAM)
        await tts.process_frame(huge_frame, FrameDirection.DOWNSTREAM)
        assert llm.dropped_turns == 2
        assert tts.dropped_replies == 2
        assert tts.speaking is False

        # Valid newer MappingProxyType turn_src passes through
        ok_frame = TextFrame(text="fresh reply")
        ok_frame.id = 210
        ok_frame.metadata = MappingProxyType({pipe_mod.TURN_SRC_KEY: 150})
        await llm.process_frame(ok_frame, FrameDirection.DOWNSTREAM)
        await tts.process_frame(ok_frame, FrameDirection.DOWNSTREAM)
        assert len(llm_out) == 1 and llm_out[0].text == "[stub-llm] fresh reply"
        assert len(tts_out) == 1 and tts.speaking is True

    asyncio.run(_run_pipeline_checks())

    # 2. BotSpeechMonitor._is_stale: MappingProxyType and missing/invalid fid after cut
    mon = ws_mod.BotSpeechMonitor()
    mon.mark_interrupted(100)

    f_map_stale = TTSStartedFrame()
    f_map_stale.id = 200
    f_map_stale.metadata = MappingProxyType({"vs_turn_src_id": 40})
    assert mon.on_frame(f_map_stale) is False

    f_no_fid = TTSStartedFrame()
    f_no_fid.id = -5  # invalid fid -> treated as stale after cut
    assert mon.on_frame(f_no_fid) is False
    assert mon.stale_frames_ignored == 2
    assert mon.speaking is False

    # 3. RawPcmSpeakSerializer: malformed session_epoch & MappingProxyType + control-char IDs
    async def _run_ser_checks():
        ser = ws_mod.RawPcmSpeakSerializer()
        # Malformed session_epoch is dropped
        for bad_epoch in ("0", True, None, -1):
            msg_frame = OutputTransportMessageUrgentFrame(message={"type": "ping"})
            msg_frame.metadata = MappingProxyType({"session_epoch": bad_epoch})
            assert await ser.serialize(msg_frame) is None

        # Matching MappingProxyType session_epoch passes
        ok_msg = OutputTransportMessageUrgentFrame(message={"type": "ping"})
        ok_msg.metadata = MappingProxyType({"session_epoch": 0})
        assert await ser.serialize(ok_msg) == '{"type": "ping"}'

        # Control chars in bargein id are stripped/rejected on deserialize
        inter = await ser.deserialize(json.dumps({"type": "bargein", "id": "bad\x00id\n"}))
        assert isinstance(inter, InterruptionFrame)
        assert inter.metadata["bargein_id"] == ""
        assert ser._pending_bargein_ids == []

        # Control chars in InterruptionFrame metadata source / bargein_id are not leaked on wire
        dirty_src = InterruptionFrame()
        dirty_src.metadata = MappingProxyType({"source": "vad\r\n"})
        out_dirty_src = json.loads(await ser.serialize(dirty_src))
        assert out_dirty_src == {"type": "interrupted"}

        dirty_bid = InterruptionFrame()
        dirty_bid.metadata = MappingProxyType({"bargein_id": "id\x07bell"})
        out_dirty_bid = json.loads(await ser.serialize(dirty_bid))
        assert out_dirty_bid == {"type": "interrupted"}

        # Control chars in text timestamp / user_id fall back safely
        tf = await ser.deserialize(
            json.dumps({
                "type": "text",
                "text": "hello world",
                "timestamp": "2026-12-26\nT00:00:00Z",
                "user_id": "user\x00evil",
            })
        )
        assert isinstance(tf, TranscriptionFrame)
        assert tf.text == "hello world"
        assert tf.user_id == "ws-user"
        assert "\n" not in tf.timestamp and "\x00" not in tf.timestamp

    asyncio.run(_run_ser_checks())


def test_cycle741_ws_server_mapping_and_cli_hardening(monkeypatch):
    """Cycle 741: MappingProxyType messages/metadata + main(argv) str/bytes & strict-ok guards."""
    import ws_server
    from types import MappingProxyType
    from pipecat.processors.frame_processor import FrameDirection
    from pipecat.frames.frames import (
        InputAudioRawFrame,
        InterruptionFrame,
        OutputTransportMessageUrgentFrame,
    )

    async def _run():
        # 1. Serializer handles MappingProxyType OutputTransportMessageUrgentFrame + clears _pending_mode
        ser = ws_server.RawPcmSpeakSerializer()
        ser._pending_mode = "whisper_loop"
        msg = MappingProxyType({"type": "pipeline.mode", "mode": "whisper_loop", "meta": MappingProxyType({"ok": True})})
        frame = OutputTransportMessageUrgentFrame(message=msg)
        raw = await ser.serialize(frame)
        assert raw is not None
        parsed = json.loads(raw)
        assert parsed == {"type": "pipeline.mode", "mode": "whisper_loop", "meta": {"ok": True}}
        assert ser._pending_mode is None

        # 2. SpeakStateWireSink.record accepts MappingProxyType and process_frame reads Mapping metadata
        emitted = []
        sink = ws_server.SpeakStateForwarder(emit=emitted.append)
        sink.record(MappingProxyType({"type": "pipeline.mode", "mode": "pipecat"}))
        sink.record(MappingProxyType({"type": "agent.speaking", "seq": 1}))
        assert len(emitted) == 2
        assert len(sink._pending) == 2

        pushed = []

        async def _capture(f, d=FrameDirection.DOWNSTREAM):
            pushed.append(f)

        sink.push_frame = _capture
        ms_intr = InterruptionFrame()
        ms_intr.metadata = MappingProxyType({"source": "mode_switch"})
        await sink.process_frame(ms_intr, FrameDirection.DOWNSTREAM)
        # mode_switch keeps & flushes pipeline.mode events and drops stale non-mode events
        flushed_msgs = [f.message for f in pushed if isinstance(f, OutputTransportMessageUrgentFrame)]
        assert [m["type"] for m in flushed_msgs] == ["pipeline.mode"]
        assert sink._pending == []

        sink.record(MappingProxyType({"type": "pipeline.mode", "mode": "pipecat"}))
        pushed.clear()
        dc_intr = InterruptionFrame()
        dc_intr.metadata = MappingProxyType({"source": "disconnect"})
        await sink.process_frame(dc_intr, FrameDirection.DOWNSTREAM)
        assert sink._pending == []
        assert not any(isinstance(f, OutputTransportMessageUrgentFrame) for f in pushed)

        # 3. AcousticBargeInTrigger reads vs_dt_rms from MappingProxyType metadata
        mon = ws_server.BotSpeechMonitor()
        mon.speaking = True
        trig = ws_server.AcousticBargeIn(mon, fast_dt_frames=1, fast_dt_min_rms=100.0)
        trig_out = []

        async def _trig_push(f, d=FrameDirection.DOWNSTREAM):
            trig_out.append(f)

        trig.push_frame = _trig_push
        audio = InputAudioRawFrame(audio=b"\x00\x00" * 160, sample_rate=16000, num_channels=1)
        audio.metadata = MappingProxyType({"vs_dt_rms": 500.0})
        await trig.process_frame(audio, FrameDirection.DOWNSTREAM)
        assert trig.bargeins == 1
        assert any(isinstance(f, InterruptionFrame) for f in trig_out)

    asyncio.run(_run())

    # 4. main(argv) rejects str/bytes/bytearray/memoryview and checks strict ok is True
    for bad_argv in ("--dry-construct", b"--dry-construct", bytearray(b"--dry-construct"), memoryview(b"--dry-construct")):
        assert ws_server.main(bad_argv) == 2

    monkeypatch.setattr(ws_server, "dry_construct", lambda **kw: {"ok": 1})
    assert ws_server.main(["--dry-construct"]) == 1
    monkeypatch.setattr(ws_server, "dry_construct", lambda **kw: {"ok": "yes"})
    assert ws_server.main(["--dry-construct"]) == 1
    monkeypatch.setattr(ws_server, "dry_construct", lambda **kw: {"ok": True})
    assert ws_server.main(["--dry-construct"]) == 0


def test_c922_hands_free_spec_tail_default():
    """Cycle 922: hands-free defaults enable the spec-only STT tail; an explicit env value still wins."""
    from ws_server import HANDS_FREE_ECHO_DEFAULTS, apply_hands_free_echo_defaults
    assert HANDS_FREE_ECHO_DEFAULTS["VS_WHISPER_SPEC_MS"] == "120"
    env = {}
    apply_hands_free_echo_defaults(env)
    assert env["VS_WHISPER_SPEC_MS"] == "120"
    env = {"VS_WHISPER_SPEC_MS": "0"}
    apply_hands_free_echo_defaults(env)
    assert env["VS_WHISPER_SPEC_MS"] == "0"
