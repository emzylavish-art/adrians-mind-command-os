"""Unit tests for xai_realtime adapter (no network, no secrets)."""

from __future__ import annotations

import sys
from pathlib import Path

_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))

from adapter import XaiRealtimeAdapter, decide_barge_in_cutoff, dry_construct  # noqa: E402


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


def _mk():
    ev, c = [], Clock()
    return XaiRealtimeAdapter(emit=ev.append, clock_ms=c), ev, c


def test_dry_construct_ok():
    assert dry_construct()["ok"] is True


def test_decide_matches_ts_reasons():
    assert decide_barge_in_cutoff(False, None, 5000)["reason"] == "idle"
    assert decide_barge_in_cutoff(True, 4800, 5000)["reason"] == "echo_guard"
    assert decide_barge_in_cutoff(True, 4000, 5000, cancel_allowed=False)["reason"] == "budget_exhausted"
    d = decide_barge_in_cutoff(True, 4000, 5000)
    assert d["cut"] and d["send_cancel"] and d["reason"] == "speech_started"


def test_turn_lifecycle_and_stt_latency():
    a, ev, c = _mk()
    a.on_server_message({"type": "input_audio_buffer.speech_stopped"})
    c.t += 180
    a.on_server_message({"type": STT_FINAL_T, "transcript": " hi "})
    a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA="})
    a.on_server_message({"type": "response.audio.delta", "delta": "AAA="})
    a.on_server_message({"type": "response.done"})
    types = [e["type"] for e in ev]
    assert types == ["pipeline.mode", "stt.final", "tts.start", "tts.chunk_played", "tts.chunk_played", "tts.end"]
    assert ev[1] == {"type": "stt.final", "text": "hi", "latency_ms": 180}
    assert all("session_id" not in e and "ts_ms" not in e for e in ev)


STT_FINAL_T = "conversation.item.input_audio_transcription.completed"


def test_bargein_cancels_after_echo_guard_only():
    a, ev, c = _mk()
    a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA="})
    c.t += 100
    assert a.on_server_message({"type": "input_audio_buffer.speech_started"}) == []  # echo guard
    assert a.utterance_id is not None
    c.t += 400
    assert a.on_server_message({"type": "input_audio_buffer.speech_started"}) == [{"type": "response.cancel"}]
    assert ev[-1]["type"] == "tts.end" and a.utterance_id is None


def test_v2v_measured_from_speech_stopped_to_first_audio():
    a, ev, c = _mk()
    a.on_server_message({"type": "input_audio_buffer.speech_stopped"})
    c.t += 620
    a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA="})
    c.t += 50
    a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA="})
    a.on_server_message({"type": "response.done"})
    a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA="})  # no new speech_stopped
    assert a.v2v_ms == [620]


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for t in tests:
        t()
        print("PASS", t.__name__)
    print(f"{len(tests)} passed")


def test_bus_bargein_cancels_playing_reply_and_ignores_stale():
    from adapter import XaiRealtimeAdapter
    clock = {"t": 1000.0}
    ev = []
    a = XaiRealtimeAdapter(emit=ev.append, clock_ms=lambda: clock["t"])
    assert a.on_speak_event({"type": "bargein", "source": "vad"}) == []  # idle
    a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA=", "response_id": "r1"})
    clock["t"] = 1010.0  # inside the 400 ms server echo guard: bus bargein still cuts
    assert a.on_speak_event({"type": "bargein", "tts_utterance_id": "old"}) == []
    assert a.stale_bargeins == 1 and a.utterance_id == "r1"
    assert a.on_speak_event({"type": "bargein", "tts_utterance_id": "r1"}) == [{"type": "response.cancel"}]
    assert a.utterance_id is None and a.bus_cancels == 1
    assert {"type": "tts.end", "utterance_id": "r1"} in ev
    a.on_speak_event({"type": "vad.speech_end"})
    clock["t"] = 1300.0
    a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA=", "response_id": "r2"})
    assert a.v2v_ms[-1] == 290


def test_reset_clears_session_state_for_reconnect():
    a, ev, c = _mk()
    a.on_server_message({"type": "input_audio_buffer.speech_stopped"})
    c.t += 200
    a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA=", "response_id": "resp-1"})
    assert a.utterance_id == "resp-1"
    assert a.v2v_ms == [200]
    assert a.utterance_seq == 1

    # Disconnect mid-speech without response.done
    a.reset()
    assert a.utterance_id is None
    assert a.speaking_started_at_ms is None
    assert a.speech_end_ms is None
    assert a._await_first_audio is False
    assert a.announced is False
    assert a.utterance_seq == 1  # monotonic
    assert a.v2v_ms == [200]  # telemetry preserved

    # Late bus barge-in for dead session must NOT cancel the new session
    c.t += 10000
    assert a.on_speak_event({"type": "bargein", "tts_utterance_id": "resp-1"}) == []

    # Reconnected session re-announces pipeline.mode, starts fresh utterance, and has clean echo guard & latency
    ev.clear()
    a.on_server_message({"type": STT_FINAL_T, "transcript": "hello again"})
    assert ev[0] == {"type": "pipeline.mode", "mode": "xai_realtime"}
    assert ev[1] == {"type": "stt.final", "text": "hello again", "latency_ms": 0}

    a.on_server_message({"type": "response.output_audio.delta", "delta": "BBB=", "response_id": "resp-2"})
    assert {"type": "tts.start", "utterance_id": "resp-2"} in ev
    assert {"type": "tts.chunk_played", "utterance_id": "resp-2"} in ev
    assert a.v2v_ms == [200]  # no bogus 10s v2v entry

    # Fresh 400 ms echo guard applies to resp-2
    c.t += 100
    assert a.on_server_message({"type": "input_audio_buffer.speech_started"}) == []
    assert a.utterance_id == "resp-2"

    # Optional emit_tts_end=True emits tts.end before clearing
    ev.clear()
    a.reset(emit_tts_end=True)
    assert ev == [{"type": "tts.end", "utterance_id": "resp-2"}]
    assert a.utterance_id is None
