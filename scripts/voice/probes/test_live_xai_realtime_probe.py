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
