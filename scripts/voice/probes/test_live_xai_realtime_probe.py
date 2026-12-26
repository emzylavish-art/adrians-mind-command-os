"""Harness logic against a FAKE in-process server (no network). Proves the flow only;
the numbers it produces are fake-clock numbers and are never reported as measured."""

from __future__ import annotations

import asyncio
import json
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
import live_xai_realtime_probe as probe  # noqa: E402


class FakeClock:
    def __init__(self):
        self.t = 0.0

    def __call__(self):
        return self.t


class FakeWS:
    """Scripted server: speech_stopped at 1.0 s, audio deltas every 0.1 s from 1.4 s,
    response.done 0.05 s after it receives response.cancel."""

    def __init__(self, clock):
        self.clock = clock
        self.sent = []
        self.queue = [(1.0, {"type": "input_audio_buffer.speech_stopped"})]
        self.queue += [(1.4 + 0.1 * i, {"type": "response.output_audio.delta", "delta": "AAA=", "response_id": "r1"})
                       for i in range(10)]

    async def send(self, raw):
        msg = json.loads(raw)
        self.sent.append(msg)
        if msg["type"] == "response.cancel":
            self.queue = [q for q in self.queue if q[0] <= self.clock.t + 0.01]
            self.queue.append((self.clock.t + 0.05, {"type": "response.done"}))

    async def recv(self):
        await asyncio.sleep(0)
        self.queue.sort(key=lambda q: q[0])
        at, msg = self.queue.pop(0)
        self.clock.t = max(self.clock.t, at)
        return json.dumps(msg)


def test_flow_against_fake_server():
    clock = FakeClock()
    ws = FakeWS(clock)
    m = asyncio.run(probe.run_session(ws, b"\x00" * 960, clock=clock, pace=False))
    assert ws.sent[0]["type"] == "session.update"
    assert ws.sent[0]["session"]["turn_detection"] == {"type": "server_vad"}
    assert any(s["type"] == "input_audio_buffer.append" for s in ws.sent)
    assert [s for s in ws.sent if s["type"] == "response.cancel"]
    assert m["v2v_ms"] == 400.0
    assert m["cancel_to_done_ms"] == 50.0
    assert "error" not in m


def test_skips_without_key(monkeypatch=None):
    os.environ.pop("XAI_VOICE_API_KEY", None)
    assert probe.main() == 0


def test_default_clip_is_pcm16_24k_speech_length():
    size = os.path.getsize(probe.DEFAULT_CLIP)
    assert size % 2 == 0 and 3.0 <= size / (2 * probe.RATE) <= 6.0


def test_cycle552_live_xai_endpoint_pcm_non_dict_error_and_clock_guards(monkeypatch, tmp_path, capsys):
    import pytest

    # _resolve_endpoint defaults on unset/blank, accepts ws/wss, rejects invalid schemes/ports/types
    monkeypatch.delenv("XAI_REALTIME_URL", raising=False)
    assert probe._resolve_endpoint() == probe.DEFAULT_ENDPOINT
    monkeypatch.setenv("XAI_REALTIME_URL", "   ")
    assert probe._resolve_endpoint() == probe.DEFAULT_ENDPOINT
    assert probe._resolve_endpoint("ws://127.0.0.1:8765/realtime") == "ws://127.0.0.1:8765/realtime"
    for bad_url in (
        "https://api.x.ai/v1/realtime",
        "wss:///no-host",
        "wss://api.x.ai:0/v1/realtime",
        "wss://api.x.ai:bad/v1/realtime",
        "wss://api.x.ai:99999/v1/realtime",
        123,
    ):
        with pytest.raises(ValueError):
            probe._resolve_endpoint(bad_url)

    # _safe_round guards bool, non-finite, and huge-int overflow
    assert probe._safe_round(True) is None
    assert probe._safe_round(float("nan")) is None
    assert probe._safe_round(float("inf")) is None
    assert probe._safe_round(10**400) is None
    assert probe._safe_round(12.345, 2) == 12.35

    # run_session rejects invalid pcm, pace, clock, and non-finite clock outputs
    ws = FakeWS(FakeClock())
    for bad_pcm in (b"", b"\x00", "not-bytes", True, 123):
        with pytest.raises(ValueError):
            asyncio.run(probe.run_session(ws, bad_pcm, clock=FakeClock(), pace=False))
    with pytest.raises(ValueError):
        asyncio.run(probe.run_session(ws, b"\x00\x00", clock=FakeClock(), pace="yes"))
    with pytest.raises(ValueError):
        asyncio.run(probe.run_session(ws, b"\x00\x00", clock="not-callable", pace=False))
    with pytest.raises(ValueError):
        asyncio.run(probe.run_session(ws, b"\x00\x00", clock=lambda: float("nan"), pace=False))

    # run_session survives malformed JSON, non-dict JSON, unhashable type, and string error payload
    class QuirkyWS:
        def __init__(self, frames):
            self.frames = list(frames)
            self.sent = []

        async def send(self, raw):
            self.sent.append(json.loads(raw))

        async def recv(self):
            await asyncio.sleep(0)
            return self.frames.pop(0)

    clock = FakeClock()
    qws = QuirkyWS([
        b"\xff\xfe",  # invalid UTF-8 bytes
        "{bad json",    # malformed JSON
        "[1, 2, 3]",    # valid JSON non-dict
        json.dumps({"type": ["unhashable"]}),  # non-string type
        json.dumps({"type": "error", "error": "rate limited"}),  # string error payload
    ])
    res = asyncio.run(probe.run_session(qws, b"\x00" * 960, clock=clock, pace=False))
    assert res["ignored_frames"] == 3
    assert res["server_types"][""] == 1
    assert res["error"] == "rate limited"

    # main() fails cleanly on invalid XAI_REALTIME_URL or odd-length PCM clip
    monkeypatch.setenv("XAI_REALTIME_URL", "http://bad-scheme.example")
    assert probe.main() != 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["status"] == "FAIL"

    monkeypatch.delenv("XAI_REALTIME_URL", raising=False)
    bad_clip = tmp_path / "odd.pcm"
    bad_clip.write_bytes(b"\x00\x01\x02")
    monkeypatch.setenv("VS_PROBE_PCM", str(bad_clip))
    monkeypatch.setenv("XAI_VOICE_API_KEY", "test-placeholder-not-real")
    assert probe.main() != 0
    payload2 = json.loads(capsys.readouterr().out)
    assert payload2["status"] == "FAIL"
    assert "even-length" in payload2["error"]

def test_cycle562_live_xai_crlf_auth_memoryview_clock_clamp_and_io_guards(monkeypatch, tmp_path, capsys):
    import pytest
    import _common

    # auth_headers rejects CR/LF in XAI_VOICE_API_KEY without echoing the secret
    monkeypatch.setenv("XAI_VOICE_API_KEY", "sk-secret\r\nX-Inject: 1")
    with pytest.raises(ValueError) as exc_info:
        _common.auth_headers()
    assert "CR/LF" in str(exc_info.value)
    assert "sk-secret" not in str(exc_info.value)

    # _resolve_endpoint rejects CR/LF injection in XAI_REALTIME_URL
    for bad_url in (
        "wss://api.x.ai/v1/realtime\r\nX-Inject: 1",
        "wss://api.x.ai/v1/realtime\nfoo",
    ):
        with pytest.raises(ValueError):
            probe._resolve_endpoint(bad_url)

    # run_session decodes memoryview JSON frames, ignores released memoryview, and clamps negative deltas
    class MemoryviewAndJitterWS:
        def __init__(self):
            self.sent = []
            mv_released = memoryview(b'{"type": "ignored"}')
            mv_released.release()
            self._frames = [
                mv_released,
                memoryview(b'{"type": "input_audio_buffer.speech_stopped"}'),
                memoryview(b'{"type": "response.output_audio.delta", "delta": "AAAA"}'),
                memoryview(b'{"type": "response.output_audio.delta", "delta": "BBBB"}'),
                memoryview(b'{"type": "response.done"}'),
            ]

        async def send(self, payload):
            self.sent.append(payload)

        async def recv(self):
            if self._frames:
                return self._frames.pop(0)
            await asyncio.sleep(0.05)
            return '{"type": "response.done"}'

    # Frame-driven clock that steps backward across speech_stopped -> first_audio,
    # during bargein, and before response.done so every delta clamp is exercised.
    class JitterClock:
        def __init__(self):
            self.t = 10.0
            self.after_barge_read = False

        def __call__(self):
            val = self.t
            if self.after_barge_read:
                self.t -= 0.05
            return val

    jclock = JitterClock()

    class TimedMemoryviewWS(MemoryviewAndJitterWS):
        async def recv(self):
            frame = await super().recv()
            if isinstance(frame, memoryview):
                try:
                    raw = bytes(frame)
                except ValueError:
                    return frame
                if b"speech_stopped" in raw:
                    jclock.t = 10.5
                elif b"AAAA" in raw:
                    jclock.t = 10.2  # earlier than speech_stopped -> v2v_ms clamps to 0.0
                elif b"BBBB" in raw:
                    jclock.t = 10.6  # >= 0.3s after first_audio (10.2) -> triggers barge-in
                    jclock.after_barge_read = True  # ticks backward during barge-in & done
                elif b"response.done" in raw:
                    jclock.t = 10.0  # earlier than cancel_sent -> cancel_to_done_ms clamps to 0.0
            return frame

    ws = TimedMemoryviewWS()
    metrics = asyncio.run(probe.run_session(ws, b"\x00\x00" * 480, clock=jclock, pace=False))
    assert metrics.get("ignored_frames") == 1
    assert metrics.get("v2v_ms") == 0.0
    assert metrics.get("bargein_to_cancel_sent_ms") == 0.0
    assert metrics.get("cancel_to_done_ms") == 0.0

    # _live rejects CR/LF key via auth_headers before opening a socket
    with pytest.raises(ValueError) as live_exc:
        asyncio.run(probe._live(b"\x00\x00", endpoint="wss://api.x.ai/v1/realtime"))
    assert "CR/LF" in str(live_exc.value)
    assert "sk-secret" not in str(live_exc.value)

    # main() returns FAIL JSON cleanly when clip file cannot be opened (OSError)
    clip = tmp_path / "unreadable.pcm"
    clip.write_bytes(b"\x00\x00")
    monkeypatch.setenv("XAI_VOICE_API_KEY", "sk-valid-test-key")
    monkeypatch.setenv("VS_PROBE_PCM", str(clip))
    monkeypatch.delenv("XAI_REALTIME_URL", raising=False)
    real_open = open

    def failing_open(path, *args, **kwargs):
        if str(path) == str(clip):
            raise PermissionError("permission denied")
        return real_open(path, *args, **kwargs)

    monkeypatch.setattr("builtins.open", failing_open)
    rc = probe.main()
    assert rc == 1
    out = capsys.readouterr().out
    payload = json.loads(out)
    assert payload["status"] == "FAIL"
    assert "OSError" in payload["error"]

def test_cycle590_live_xai_connection_closed_streamer_error_and_close_guard(monkeypatch):
    """Cycle 590: ConnectionClosed returns closed_early cleanly, unexpected streamer errors
    propagate instead of being swallowed, and _live close() errors do not mask run_session errors."""
    import pytest
    class ConnectionClosedError(Exception):
        pass

    # 1. Early ConnectionClosed on initial SESSION_UPDATE send
    class ClosedOnFirstSendWS:
        async def send(self, _data):
            raise ConnectionClosedError("closed immediately")
        async def recv(self):
            raise AssertionError("recv should not be called after initial send closed")

    m1 = asyncio.run(probe.run_session(ClosedOnFirstSendWS(), b"\x00\x00" * 480, pace=False))
    assert m1.get("closed_early") is True

    # 2. ConnectionClosed during recv exits cleanly with closed_early=True
    class ClosedOnRecvWS:
        async def send(self, _data):
            return None
        async def recv(self):
            raise ConnectionClosedError("peer closed")

    m2 = asyncio.run(probe.run_session(ClosedOnRecvWS(), b"\x00\x00" * 480, pace=False))
    assert m2.get("closed_early") is True

    # 3. Unexpected non-ConnectionClosed exception in streamer propagates
    class FailingStreamerWS:
        def __init__(self):
            self.sends = 0
        async def send(self, _data):
            self.sends += 1
            if self.sends >= 2:
                raise RuntimeError("streamer send boom")
        async def recv(self):
            await asyncio.sleep(0.05)
            return json.dumps({"type": "response.done"})

    with pytest.raises(RuntimeError, match="streamer send boom"):
        asyncio.run(probe.run_session(FailingStreamerWS(), b"\x00\x00" * 480, pace=False))

    # 4. _live() close() failure does not mask run_session() failure
    class FakeWS:
        closed = False
        async def close(self):
            self.closed = True
            raise RuntimeError("close boom")

    fake_ws = FakeWS()

    async def fake_connect(*_args, **_kwargs):
        return fake_ws

    async def fake_run_session(_ws, _pcm):
        raise ValueError("session boom")

    import types
    fake_websockets = types.SimpleNamespace(connect=fake_connect)
    monkeypatch.setitem(sys.modules, "websockets", fake_websockets)
    monkeypatch.setenv("XAI_VOICE_API_KEY", "sk-valid-test-key")
    monkeypatch.setattr(probe, "run_session", fake_run_session)
    with pytest.raises(ValueError, match="session boom"):
        asyncio.run(probe._live(b"\x00\x00" * 480, endpoint="wss://api.x.ai/v1/realtime"))
    assert fake_ws.closed is True

def test_cycle626_adapter_v2v_list_post_audio_speech_stopped_closed_send_and_main_honesty(monkeypatch, tmp_path, capsys):
    """Cycle 626:
    1. adapter_v2v_ms preserves XaiRealtimeAdapter.v2v_ms as a rounded float list instead of None.
    2. A post-audio input_audio_buffer.speech_stopped does not overwrite t['speech_stopped'] and clamp v2v_ms to 0.0.
    3. ConnectionClosed during barge-in response.cancel send marks closed_early without recording fake cancel timing.
    4. main() returns FAIL (not OK) when the session closes early or ends without a real v2v_ms measurement.
    """
    class ConnectionClosedError(Exception):
        pass

    # 1 & 2. adapter_v2v_ms list + post-audio speech_stopped preservation
    clock = FakeClock()

    class PostAudioSpeechStoppedWS:
        def __init__(self):
            self.sent = []
            self.queue = [
                (1.0, {"type": "input_audio_buffer.speech_stopped"}),
                (1.4, {"type": "response.output_audio.delta", "delta": "AAA=", "response_id": "r1"}),
                # Late speech_stopped during assistant playback must not corrupt v2v_ms
                (1.5, {"type": "input_audio_buffer.speech_stopped"}),
                (1.75, {"type": "response.output_audio.delta", "delta": "BBB=", "response_id": "r1"}),
            ]

        async def send(self, raw):
            msg = json.loads(raw)
            self.sent.append(msg)
            if msg["type"] == "response.cancel":
                self.queue.append((clock.t + 0.05, {"type": "response.done"}))

        async def recv(self):
            await asyncio.sleep(0)
            self.queue.sort(key=lambda q: q[0])
            at, msg = self.queue.pop(0)
            clock.t = max(clock.t, at)
            return json.dumps(msg)

    m = asyncio.run(probe.run_session(PostAudioSpeechStoppedWS(), b"\x00" * 960, clock=clock, pace=False))
    assert m["v2v_ms"] == 400.0
    assert m["adapter_v2v_ms"] == [400.0]
    assert m["cancel_to_done_ms"] == 50.0

    # 3. ConnectionClosed while sending response.cancel sets closed_early and omits fake bargein_to_cancel_sent_ms
    clock2 = FakeClock()

    class ClosedOnCancelSendWS:
        def __init__(self):
            self.queue = [
                (1.0, {"type": "input_audio_buffer.speech_stopped"}),
                (1.4, {"type": "response.output_audio.delta", "delta": "AAA=", "response_id": "r1"}),
                (1.75, {"type": "response.output_audio.delta", "delta": "BBB=", "response_id": "r1"}),
            ]

        async def send(self, raw):
            msg = json.loads(raw)
            if msg["type"] == "response.cancel":
                raise ConnectionClosedError("closed during cancel send")

        async def recv(self):
            await asyncio.sleep(0)
            self.queue.sort(key=lambda q: q[0])
            at, msg = self.queue.pop(0)
            clock2.t = max(clock2.t, at)
            return json.dumps(msg)

    m_cancel = asyncio.run(probe.run_session(ClosedOnCancelSendWS(), b"\x00" * 960, clock=clock2, pace=False))
    assert m_cancel.get("closed_early") is True
    assert "bargein_to_cancel_sent_ms" not in m_cancel
    assert "cancel_to_done_ms" not in m_cancel
    assert m_cancel["v2v_ms"] == 400.0
    assert m_cancel["adapter_v2v_ms"] == [400.0]

    # 4. main() fails honestly when _live() returns closed_early or empty timings without v2v_ms
    clip = tmp_path / "ok.pcm"
    clip.write_bytes(b"\x00\x00" * 480)
    monkeypatch.setenv("XAI_VOICE_API_KEY", "test-placeholder-not-real")
    monkeypatch.setenv("VS_PROBE_PCM", str(clip))
    monkeypatch.delenv("XAI_REALTIME_URL", raising=False)

    async def fake_live_closed(_pcm, endpoint=None):
        return {"closed_early": True, "connect_ms": 12.3, "adapter_v2v_ms": []}

    monkeypatch.setattr(probe, "_live", fake_live_closed)
    assert probe.main() == 1
    out1 = json.loads(capsys.readouterr().out)
    assert out1["status"] == "FAIL"
    assert "closed before voice-to-voice" in out1["error"]

    async def fake_live_timeout(_pcm, endpoint=None):
        return {"connect_ms": 15.0, "adapter_v2v_ms": []}

    monkeypatch.setattr(probe, "_live", fake_live_timeout)
    assert probe.main() == 1
    out2 = json.loads(capsys.readouterr().out)
    assert out2["status"] == "FAIL"
    assert "ended before voice-to-voice" in out2["error"]


def test_cycle653_live_xai_pcm_cap_ws_endpoint_and_timing_guards(monkeypatch, tmp_path, capsys):
    """Cycle 653: live_xai_realtime_probe endpoint chars/fragment, ws guard, PCM size cap, and timing validation."""
    import pytest
    # 1. _resolve_endpoint rejects control chars, embedded whitespace, and fragments
    for bad in (
        "wss://api.x.ai/v1/realtime\t?model=grok",
        "wss://api.x.ai/v1/realtime model",
        "wss://api.x.ai/v1/realtime#frag",
        "wss://api.x.ai/v1/realtime\x00",
    ):
        with pytest.raises(ValueError):
            probe._resolve_endpoint(bad)

    # 2. run_session rejects ws objects missing callable send/recv
    with pytest.raises(ValueError, match="callable send and recv"):
        asyncio.run(probe.run_session(object(), b"\x00\x00"))

    # 3. _validate_pcm and _live reject PCM exceeding MAX_PCM_BYTES before opening a websocket
    monkeypatch.setattr(probe, "MAX_PCM_BYTES", 8)
    with pytest.raises(ValueError, match="MAX_PCM_BYTES"):
        probe._validate_pcm(b"\x00" * 10)
    with pytest.raises(ValueError, match="MAX_PCM_BYTES"):
        asyncio.run(probe._live(b"\x00" * 10))

    # 4. main() rejects oversized PCM file before reading all of it, and fails cleanly on negative/NaN timings
    big_clip = tmp_path / "big.pcm"
    big_clip.write_bytes(b"\x00" * 10)
    monkeypatch.setenv("XAI_VOICE_API_KEY", "test-placeholder-not-real")
    monkeypatch.setenv("VS_PROBE_PCM", str(big_clip))
    monkeypatch.delenv("XAI_REALTIME_URL", raising=False)
    assert probe.main() == 1
    out_big = json.loads(capsys.readouterr().out)
    assert out_big["status"] == "FAIL"
    assert "MAX_PCM_BYTES" in out_big["error"]

    ok_clip = tmp_path / "small.pcm"
    ok_clip.write_bytes(b"\x00" * 8)
    monkeypatch.setenv("VS_PROBE_PCM", str(ok_clip))

    async def fake_live_neg(_pcm, endpoint=None):
        return {"v2v_ms": -5.0, "adapter_v2v_ms": []}

    monkeypatch.setattr(probe, "_live", fake_live_neg)
    assert probe.main() == 1
    out_neg = json.loads(capsys.readouterr().out)
    assert out_neg["status"] == "FAIL"
    assert "invalid v2v_ms" in out_neg["error"]

    async def fake_live_nan(_pcm, endpoint=None):
        return {"v2v_ms": float("nan"), "adapter_v2v_ms": []}

    monkeypatch.setattr(probe, "_live", fake_live_nan)
    assert probe.main() == 1
    out_nan = json.loads(capsys.readouterr().out)
    assert out_nan["status"] == "FAIL"
    assert "invalid v2v_ms" in out_nan["error"]


def test_cycle682_live_probe_ignores_empty_audio_deltas_and_redacts_server_errors(monkeypatch):
    # 1. Empty/whitespace audio deltas must NOT set first_audio or trigger premature barge-in
    clock_state = {"t": 10.0}

    class EmptyDeltaWS:
        def __init__(self):
            self.sent = []
            self.frames = [
                (10.0, json.dumps({"type": "input_audio_buffer.speech_stopped"})),
                (10.1, json.dumps({"type": "response.output_audio.delta", "delta": "   "})),
                (10.5, json.dumps({"type": "response.output_audio.delta", "delta": ""})),
                (10.6, json.dumps({"type": "response.output_audio.delta", "delta": "AAAA"})),
                (11.0, json.dumps({"type": "response.output_audio.delta", "delta": "BBBB"})),
                (11.1, json.dumps({"type": "response.done"})),
            ]
            self.i = 0

        async def send(self, s):
            self.sent.append(json.loads(s))

        async def recv(self):
            if self.i >= len(self.frames):
                raise asyncio.TimeoutError()
            ts, f = self.frames[self.i]
            self.i += 1
            clock_state["t"] = ts
            return f

    ws = EmptyDeltaWS()
    metrics = asyncio.run(probe.run_session(ws, b"\x00\x00" * 480, clock=lambda: clock_state["t"], pace=False))
    # First non-empty delta arrived at 10.6 (600 ms after speech_stopped at 10.0), NOT 10.1
    assert metrics["v2v_ms"] == 600.0
    assert metrics["adapter_v2v_ms"] == [600.0]
    # Barge-in fired on BBBB at 11.0 (400 ms after first non-empty delta at 10.6)
    assert any(msg.get("type") == "response.cancel" for msg in ws.sent)
    assert metrics["cancel_to_done_ms"] == 100.0

    # 2. Server error message containing secret key is redacted and capped at 200 chars
    secret = "sk-xai-secret-value-682"
    monkeypatch.setenv("XAI_VOICE_API_KEY", secret)

    class ErrorWS:
        def __init__(self):
            self.done = False

        async def send(self, s):
            pass

        async def recv(self):
            if self.done:
                raise asyncio.TimeoutError()
            self.done = True
            return json.dumps({
                "type": "error",
                "error": {"message": f"Rejected bearer {secret} " + ("x" * 300)},
            })

    err_metrics = asyncio.run(probe.run_session(ErrorWS(), b"\x00\x00" * 480, pace=False))
    assert "error" in err_metrics
    assert secret not in err_metrics["error"]
    assert "[REDACTED]" in err_metrics["error"]
    assert len(err_metrics["error"]) <= 200


def test_cycle729_live_xai_mapping_and_clip_control_char_guards(monkeypatch, capsys, tmp_path):
    """Cycle 729: live_xai_realtime_probe rejects control chars in VS_PROBE_PCM and accepts Mapping results."""
    from types import MappingProxyType
    import live_xai_realtime_probe as probe

    # 1. Control chars / NUL in VS_PROBE_PCM return clean FAILED instead of uncaught ValueError
    monkeypatch.setenv("XAI_VOICE_API_KEY", "xai-key-729")
    for bad_clip in ("clip\n.pcm", "clip\r.pcm", "clip\x7f.pcm"):
        monkeypatch.setenv("VS_PROBE_PCM", bad_clip)
        rc = probe.main()
        assert rc == 1
        out = json.loads(capsys.readouterr().out)
        assert out["status"] == "FAIL"
        assert "control characters" in out["error"]
    monkeypatch.setattr(probe.os, "environ", {"XAI_VOICE_API_KEY": "xai-key-729", "VS_PROBE_PCM": "clip\x00.pcm"})
    rc = probe.main()
    assert rc == 1
    out = json.loads(capsys.readouterr().out)
    assert out["status"] == "FAIL"
    assert "control characters" in out["error"]
    monkeypatch.undo()
    monkeypatch.setenv("XAI_VOICE_API_KEY", "xai-key-729")

    # 2. main() accepts MappingProxyType from _live()
    pcm_file = tmp_path / "clip.pcm"
    pcm_file.write_bytes(b"\x00\x00" * 48)
    monkeypatch.setenv("VS_PROBE_PCM", str(pcm_file))

    async def _fake_live(pcm, endpoint=None):
        return MappingProxyType({
            "connect_ms": 12.5,
            "v2v_ms": 340.0,
            "bargein_to_cancel_sent_ms": 1.2,
            "cancel_to_done_ms": 45.0,
            "server_types": MappingProxyType({"response.done": 1}),
        })

    monkeypatch.setattr(probe, "_live", _fake_live)
    rc = probe.main()
    assert rc == 0
    out = json.loads(capsys.readouterr().out)
    assert out["status"] == "OK"
    assert out["timings_ms"]["v2v_ms"] == 340.0
