"""whisper_loop streaming checks via pipecat.tests.utils.run_test (in-process, no audio, no network).

Verifies transcripts reach Speak State (stt.partial/stt.final) and the reply starts on a
stable partial BEFORE stt.final (early start, no intermediate write).
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

_HERE = Path(__file__).resolve().parent
for p in (_HERE, _HERE.parent / "speak_state"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from pipecat.frames.frames import InterimTranscriptionFrame, TextFrame, TranscriptionFrame  # noqa: E402
from pipecat.pipeline.pipeline import Pipeline  # noqa: E402
from pipecat.tests.utils import run_test  # noqa: E402

from loop import StubLLM, StubTTS  # noqa: E402
from speak_state_bridge import SpeakStateBridge  # noqa: E402


def _ts():
    return "2026-11-09T00:00:00Z"


def _run(frames):
    events: list[dict] = []
    pipe = Pipeline([StubLLM(), StubTTS(), SpeakStateBridge(emit=events.append, mode="whisper_loop")])
    down, _ = asyncio.run(run_test(pipe, frames_to_send=frames))
    return events, list(down)


def _is_reply(f):
    return type(f) is TextFrame


def test_early_start_before_final_and_transcripts_pass_through():
    events, down = _run([
        InterimTranscriptionFrame(text="turn", user_id="u", timestamp=_ts()),
        InterimTranscriptionFrame(text="turn the lights", user_id="u", timestamp=_ts()),
        TranscriptionFrame(text="turn the lights off", user_id="u", timestamp=_ts()),
    ])
    types = [e["type"] for e in events]
    assert types.count("stt.partial") == 2 and types.count("stt.final") == 1
    order = [("reply" if _is_reply(f) else type(f).__name__) for f in down
             if _is_reply(f) or isinstance(f, (InterimTranscriptionFrame, TranscriptionFrame))]
    assert order == ["InterimTranscriptionFrame", "InterimTranscriptionFrame", "reply", "TranscriptionFrame"]


def test_short_utterance_replies_on_final_once():
    _, down = _run([
        InterimTranscriptionFrame(text="stop", user_id="u", timestamp=_ts()),
        TranscriptionFrame(text="stop", user_id="u", timestamp=_ts()),
    ])
    replies = [f for f in down if _is_reply(f)]
    assert len(replies) == 1 and replies[0].text == "[whisper-llm] stop"


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for t in tests:
        t()
        print("PASS", t.__name__)
    print(f"{len(tests)} passed")
