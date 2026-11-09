"""Unit tests for whisper_loop skeleton (no live audio, no network, no secrets)."""

from __future__ import annotations

import sys
from pathlib import Path

_HERE = Path(__file__).resolve().parent
_SPEAK_STATE = _HERE.parent / "speak_state"
for p in (_HERE, _SPEAK_STATE):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from pipecat.frames.frames import InterruptionFrame, TTSStartedFrame  # noqa: E402

from loop import MODE, build_processors, dry_construct  # noqa: E402
from speak_state_bridge import SpeakStateBridge, mode_event  # noqa: E402


def test_mode_announce_emits_whisper_loop():
    events: list[dict] = []
    processors = build_processors(emit=events.append)
    bridge = next(p for p in processors if isinstance(p, SpeakStateBridge))
    assert bridge.mode == "whisper_loop"
    bridge.announce_mode()
    assert events == [{"type": "pipeline.mode", "mode": "whisper_loop"}]
    assert mode_event(MODE) == {"type": "pipeline.mode", "mode": "whisper_loop"}


def test_bargein_via_shared_bridge_yields_interruption():
    events: list[dict] = []
    processors = build_processors(emit=events.append)
    bridge = next(p for p in processors if isinstance(p, SpeakStateBridge))
    bridge.state.frame_to_inbound(TTSStartedFrame(context_id="utt-wl-1"))
    out = bridge.state.on_speak_event(
        {"type": "bargein", "source": "vad", "tts_utterance_id": "utt-wl-1"}
    )
    assert isinstance(out, InterruptionFrame)
    assert bridge.state.utterance_id is None


def test_dry_construct_ok():
    result = dry_construct()
    assert result["ok"] is True
    assert result["mode"] == "whisper_loop"
    assert result["speak_state_bridge"] is True
    assert result["bridge_mode_announce"] == {"type": "pipeline.mode", "mode": "whisper_loop"}
    assert "SpeakStateBridge" in result["processor_types"]
    assert "StubWhisperSTT" in result["processor_types"]
    assert result["no_disk_speak_step"] is True


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for t in tests:
        t()
        print("PASS", t.__name__)
    print(f"{len(tests)} passed")
    sys.exit(0)
