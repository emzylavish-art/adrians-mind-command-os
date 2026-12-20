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
from speak_state_bridge import SpeakStateBridge  # noqa: E402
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


def test_set_mode_resets_outgoing_target_session_state():
    async def go():
        emitted, sent = [], []
        pc = SpeakStateBridge(emit=lambda e: None, mode="pipecat")
        xai = XaiRealtimeAdapter(emit=lambda e: None)
        r = SpeakModeRouter({"pipecat": pc, "xai_realtime": xai},
                            "pipecat", emit=emitted.append, send=sent.append)
        # Seed speech_end_t on pipecat, then switch to xai_realtime
        await r.handle({"type": "vad.speech_end"})
        assert pc.state.speech_end_t is not None
        await r.set_mode("xai_realtime")
        assert pc.state.speech_end_t is None
        assert pc.state.utterance_id is None

        # Seed speech_end_ms + active utterance on xai_realtime, then switch back
        await r.handle({"type": "vad.speech_end"})
        xai.on_server_message({"type": "response.output_audio.delta", "delta": "AAA="})
        assert xai.utterance_id is not None and xai.speech_end_ms is not None
        cut = await r.set_mode("pipecat")
        assert cut is True
        assert sent == [{"type": "response.cancel"}]
        assert xai.utterance_id is None
        assert xai.speaking_started_at_ms is None
        assert xai.speech_end_ms is None
        assert xai._await_first_audio is False

    asyncio.run(go())


def test_reset_clears_all_targets_and_reannounces_on_reconnect():
    async def go():
        emitted = []
        pc = SpeakStateBridge(emit=lambda e: None, mode="pipecat")
        xai = XaiRealtimeAdapter(emit=lambda e: None)
        r = SpeakModeRouter({"pipecat": pc, "xai_realtime": xai},
                            "pipecat", emit=emitted.append)
        pc.state.utterance_id = "utt-9"
        pc.state.mark_speech_end()
        xai.on_server_message({"type": "input_audio_buffer.speech_stopped"})
        xai.on_server_message({"type": "response.output_audio.delta", "delta": "AAA="})

        r.reset(reannounce=True)
        assert pc.state.utterance_id is None and pc.state.speech_end_t is None
        assert xai.utterance_id is None and xai.speech_end_ms is None
        assert xai._await_first_audio is False and xai.announced is False
        assert r.mode == "pipecat"
        assert emitted == [
            {"type": "pipeline.mode", "mode": "pipecat"},
            {"type": "pipeline.mode", "mode": "pipecat"},
        ]

    asyncio.run(go())


def test_pipeline_mode_event_missing_mode_raises_value_error():
    async def go():
        r = SpeakModeRouter({"pipecat": FakeBridge()}, "pipecat")
        try:
            await r.handle({"type": "pipeline.mode"})
        except ValueError:
            return
        raise AssertionError("expected ValueError")

    asyncio.run(go())
