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
