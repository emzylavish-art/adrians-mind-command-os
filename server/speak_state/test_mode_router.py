"""SpeakModeRouter: one bus subscription, mode switch mid-session drops no bargein."""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

_HERE = Path(__file__).resolve().parent
for p in (_HERE, _HERE.parent / "xai_realtime"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from mode_router import SpeakModeRouter  # noqa: E402
from adapter import XaiRealtimeAdapter  # noqa: E402


class FakeBridge:
    def __init__(self):
        self.speaking = True
        self.got = []

    async def handle_speak_event(self, ev):
        self.got.append(ev)
        if ev.get("type") == "bargein" and self.speaking:
            self.speaking = False
            return True
        return False


def test_routes_to_active_and_switch_drops_no_bargein():
    async def go():
        emitted, sent = [], []
        pc, wl = FakeBridge(), FakeBridge()
        xai = XaiRealtimeAdapter(emit=lambda e: None)
        r = SpeakModeRouter({"pipecat": pc, "whisper_loop": wl, "xai_realtime": xai},
                            "pipecat", emit=emitted.append, send=sent.append)
        assert emitted == [{"type": "pipeline.mode", "mode": "pipecat"}]
        # switch while pipecat speaks: outgoing mode is cut, new mode announced
        assert await r.handle({"type": "pipeline.mode", "mode": "xai_realtime"}) is False
        assert pc.speaking is False and pc.got[-1]["source"] == "mode_switch"
        assert emitted[-1] == {"type": "pipeline.mode", "mode": "xai_realtime"}
        # xai reply starts, user barges in right after the switch: reaches xai, cancel sent
        xai.on_server_message({"type": "response.output_audio.delta", "delta": "AAA="})
        assert await r.handle({"type": "bargein", "source": "vad"}) is True
        assert sent == [{"type": "response.cancel"}]
        assert len(pc.got) == 1 and wl.got == []
        await r.set_mode("whisper_loop")
        assert await r.handle({"type": "bargein", "source": "vad"}) is True
        assert r.routed == {"pipecat": 1, "whisper_loop": 1, "xai_realtime": 2} and r.switches == 2

    asyncio.run(go())


def test_rejects_unknown_mode():
    try:
        SpeakModeRouter({"pipecat": FakeBridge()}, "xai_realtime")
    except ValueError:
        return
    raise AssertionError("expected ValueError")
