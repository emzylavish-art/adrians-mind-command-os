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
