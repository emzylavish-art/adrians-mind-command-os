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

def test_decide_barge_in_cutoff_hardens_non_finite_and_bool_inputs():
    # NaN / inf / bool now_ms must fail safe to echo_guard when speaking_started_at_ms > 0
    assert decide_barge_in_cutoff(True, 1000.0, float("nan"))["reason"] == "echo_guard"
    assert decide_barge_in_cutoff(True, 1000.0, float("inf"))["reason"] == "echo_guard"
    assert decide_barge_in_cutoff(True, 1000.0, True)["reason"] == "echo_guard"  # type: ignore[arg-type]
    # Non-finite speaking_started_at_ms falls back to 0 (no permanent lock in echo_guard)
    assert decide_barge_in_cutoff(True, float("inf"), 2000.0)["reason"] == "speech_started"
    assert decide_barge_in_cutoff(True, float("nan"), 2000.0)["reason"] == "speech_started"
    # Non-finite echo_guard_ms falls back to BARGE_IN_ECHO_GUARD_MS; negative clamps to 0
    assert decide_barge_in_cutoff(True, 1000.0, 1200.0, echo_guard_ms=float("nan"))["reason"] == "echo_guard"  # type: ignore[arg-type]
    assert decide_barge_in_cutoff(True, 1000.0, 1001.0, echo_guard_ms=-50)["reason"] == "speech_started"


def test_malformed_server_and_speak_events_ignored_safely():
    a, ev, c = _mk()
    # Non-dict server messages and speak events must not crash or announce mode
    for bad in (None, "bad", 123, ["list"]):
        assert a.on_server_message(bad) == []  # type: ignore[arg-type]
        assert a.on_speak_event(bad) == []  # type: ignore[arg-type]
    assert ev == []
    assert a.announced is False

    # Dict with non-string type announces mode once, emits nothing else
    assert a.on_server_message({"type": 999}) == []
    assert ev == [{"type": "pipeline.mode", "mode": "xai_realtime"}]

    # Non-string STT delta/transcript and whitespace/non-string audio delta are safely normalized/ignored
    ev.clear()
    a.on_server_message({"type": "conversation.item.input_audio_transcription.delta", "delta": 123, "transcript": "fallback"})
    a.on_server_message({"type": "conversation.item.input_audio_transcription.delta", "delta": ["bad"], "transcript": 456})
    a.on_server_message({"type": STT_FINAL_T, "transcript": 789})
    assert ev == [
        {"type": "stt.partial", "text": "fallback", "latency_ms": 0},
        {"type": "stt.final", "text": "", "latency_ms": 0},
    ]

    ev.clear()
    for bad_delta in ("", "   ", 123, True, ["AAA="]):
        a.on_server_message({"type": "response.output_audio.delta", "delta": bad_delta, "response_id": "r-bad"})
    assert ev == []
    assert a.utterance_id is None


def test_audio_delta_response_id_normalization_and_implicit_switch():
    a, ev, c = _mk()
    # Non-string / whitespace response_id falls back to utt-1
    a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA=", "response_id": "   "})
    assert a.utterance_id == "utt-1"
    a.on_server_message({"type": "response.done"})

    # New distinct response_id arriving without response.done cleanly closes prior utterance
    ev.clear()
    a.on_server_message({"type": "response.output_audio.delta", "delta": "BBB=", "response_id": " resp-A "})
    a.on_server_message({"type": "response.output_audio.delta", "delta": "CCC="})  # omitted response_id keeps resp-A
    a.on_server_message({"type": "response.output_audio.delta", "delta": "DDD=", "response_id": "resp-B"})
    assert ev == [
        {"type": "tts.start", "utterance_id": "resp-A"},
        {"type": "tts.chunk_played", "utterance_id": "resp-A"},
        {"type": "tts.chunk_played", "utterance_id": "resp-A"},
        {"type": "tts.end", "utterance_id": "resp-A"},
        {"type": "tts.start", "utterance_id": "resp-B"},
        {"type": "tts.chunk_played", "utterance_id": "resp-B"},
    ]
    assert a.utterance_id == "resp-B"

    # Non-string tts_utterance_id on bus bargein is treated as stale, trimmed string matches
    assert a.on_speak_event({"type": "bargein", "tts_utterance_id": 42}) == []
    assert a.stale_bargeins == 1
    assert a.on_speak_event({"type": "bargein", "tts_utterance_id": " resp-B "}) == [{"type": "response.cancel"}]
    assert a.bus_cancels == 1
    assert a.utterance_id is None


def test_non_finite_and_backwards_clock_values_never_crash():
    ev: list[dict] = []
    clock_val = [float("nan")]
    a = XaiRealtimeAdapter(emit=ev.append, clock_ms=lambda: clock_val[0])

    a.on_server_message({"type": "input_audio_buffer.speech_stopped"})
    assert a.speech_end_ms is None
    assert a._await_first_audio is False

    a.on_server_message({"type": STT_FINAL_T, "transcript": "hi"})
    assert ev[-1] == {"type": "stt.final", "text": "hi", "latency_ms": 0}

    # Valid speech_stopped followed by NaN clock at first audio: no crash, no bogus v2v
    clock_val[0] = 5000.0
    a.on_server_message({"type": "input_audio_buffer.speech_stopped"})
    clock_val[0] = float("inf")
    a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA=", "response_id": "r-inf"})
    assert a.utterance_id == "r-inf"
    assert a.speaking_started_at_ms is None
    assert a.v2v_ms == []

    # Backwards clock step clamps stt latency and v2v_ms to 0
    a.reset()
    clock_val[0] = 5000.0
    a.on_speak_event({"type": "vad.speech_end"})
    clock_val[0] = 4500.0
    a.on_server_message({"type": STT_FINAL_T, "transcript": "skew"})
    assert ev[-1] == {"type": "stt.final", "text": "skew", "latency_ms": 0}
    a.on_server_message({"type": "response.output_audio.delta", "delta": "BBB=", "response_id": "r-skew"})
    assert a.v2v_ms == [0]


def test_adapter_validates_callbacks_handles_raising_clock_and_overflow_delta():
    for fn in (
        lambda: XaiRealtimeAdapter(emit=None),  # type: ignore[arg-type]
        lambda: XaiRealtimeAdapter(emit=lambda e: None, clock_ms="nope"),  # type: ignore[arg-type]
    ):
        try:
            fn()
            raise AssertionError("expected ValueError")
        except ValueError:
            pass

    def broken_clock():
        raise RuntimeError("clock exploded")

    ev: list[dict] = []
    a_bad = XaiRealtimeAdapter(emit=ev.append, clock_ms=broken_clock)
    a_bad.on_server_message({"type": "input_audio_buffer.speech_stopped"})
    assert a_bad.speech_end_ms is None
    a_bad.on_server_message({"type": STT_FINAL_T, "transcript": "ok"})
    assert ev[-1] == {"type": "stt.final", "text": "ok", "latency_ms": 0}

    # Overflowing delta (1e308 - (-1e308) == inf) must not raise OverflowError
    ev2: list[dict] = []
    tick = [-1e308]
    a_ovf = XaiRealtimeAdapter(emit=ev2.append, clock_ms=lambda: tick[0])
    a_ovf.on_server_message({"type": "input_audio_buffer.speech_stopped"})
    tick[0] = 1e308
    a_ovf.on_server_message({"type": STT_FINAL_T, "transcript": "huge"})
    assert ev2[-1] == {"type": "stt.final", "text": "huge", "latency_ms": 0}
    a_ovf.on_server_message({"type": "response.output_audio.delta", "delta": "AAA=", "response_id": "r-ovf"})
    assert a_ovf.v2v_ms == []


def test_cycle560_adapter_huge_int_overflow_guards():
    from adapter import _is_finite_number, _to_finite_float

    huge = 10**400
    assert _to_finite_float(huge) is None
    assert _is_finite_number(huge) is False
    assert _is_finite_number(True) is False
    assert _is_finite_number(False) is False

    # Huge arbitrary-precision ints must not raise OverflowError in decide_barge_in_cutoff
    d_guard = decide_barge_in_cutoff(True, 1000.0, 1500.0, True, echo_guard_ms=huge)  # type: ignore[arg-type]
    assert d_guard == {"cut": True, "send_cancel": True, "reason": "speech_started"}
    d_started = decide_barge_in_cutoff(True, huge, 1500.0, True)  # type: ignore[arg-type]
    assert d_started == {"cut": True, "send_cancel": True, "reason": "speech_started"}
    d_now = decide_barge_in_cutoff(True, 1000.0, huge, True)  # type: ignore[arg-type]
    assert d_now == {"cut": False, "send_cancel": False, "reason": "echo_guard"}

    # Clock returning 10**400 and mutated huge speech_end_ms must not raise OverflowError
    ev: list[dict] = []
    tick: list[object] = [huge]
    a = XaiRealtimeAdapter(emit=ev.append, clock_ms=lambda: tick[0])  # type: ignore[arg-type]
    a.on_server_message({"type": "input_audio_buffer.speech_stopped"})
    assert a.speech_end_ms is None
    a.speech_end_ms = huge  # type: ignore[assignment]
    a._await_first_audio = True
    tick[0] = 2000.0
    a.on_server_message({"type": STT_FINAL_T, "transcript": "overflow-safe"})
    assert ev[-1] == {"type": "stt.final", "text": "overflow-safe", "latency_ms": 0}
    a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA=", "response_id": "r-huge"})
    assert a.v2v_ms == []


def test_cycle582_v2v_cap_response_cancelled_and_stale_speech_end_clear():
    # Invalid max_v2v_samples rejected eagerly
    for bad in (0, -1, True, 1.5, 10**400):
        try:
            XaiRealtimeAdapter(emit=lambda e: None, max_v2v_samples=bad)  # type: ignore[arg-type]
            raise AssertionError(f"expected ValueError for {bad!r}")
        except ValueError:
            pass

    ev: list[dict] = []
    t = [1000.0]
    a = XaiRealtimeAdapter(emit=ev.append, clock_ms=lambda: t[0], max_v2v_samples=3)
    for i in range(5):
        t[0] = 1000.0 + i * 1000.0
        a.on_server_message({"type": "input_audio_buffer.speech_stopped"})
        t[0] += 100.0 + i * 10.0
        a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA=", "response_id": f"r-{i}"})
        a.on_server_message({"type": "response.cancelled"})
        assert a.utterance_id is None
        assert a.speech_end_ms is None
        assert a._await_first_audio is False
    # Capped to newest 3 samples
    assert a.v2v_ms == [120, 130, 140]

    # Barge-in clears speech_end_ms and _await_first_audio so late audio cannot log bogus v2v
    t[0] = 10000.0
    a.on_server_message({"type": "input_audio_buffer.speech_stopped"})
    t[0] = 10200.0
    a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA=", "response_id": "r-barge"})
    t[0] = 10800.0
    assert a.on_server_message({"type": "input_audio_buffer.speech_started"}) == [{"type": "response.cancel"}]
    assert a.speech_end_ms is None and a._await_first_audio is False
    # Idle speech_started clears any pending speech_end_ms
    t[0] = 11000.0
    a.on_server_message({"type": "input_audio_buffer.speech_stopped"})
    t[0] = 11100.0
    assert a.on_server_message({"type": "input_audio_buffer.speech_started"}) == []
    assert a.speech_end_ms is None and a._await_first_audio is False

def test_cycle612_cancelled_response_drops_trailing_audio_and_clears_speech_end():
    ev: list[dict] = []
    t = [1000.0]
    a = XaiRealtimeAdapter(emit=ev.append, clock_ms=lambda: t[0])

    # Turn 1: server starts speaking resp-1
    a.on_server_message({"type": "input_audio_buffer.speech_stopped"})
    t[0] = 1200.0
    a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA=", "response_id": "resp-1"})
    assert a.utterance_id == "resp-1"

    # Speak State bus barge-in cancels resp-1 and clears speech_end_ms
    t[0] = 1500.0
    assert a.on_speak_event({"type": "bargein", "tts_utterance_id": "resp-1"}) == [{"type": "response.cancel"}]
    assert a.utterance_id is None
    assert a.speech_end_ms is None
    ev.clear()

    # Trailing in-flight audio delta for cancelled resp-1 must NOT resurrect tts.start/tts.chunk_played
    a.on_server_message({"type": "response.output_audio.delta", "delta": "BBB=", "response_id": "resp-1"})
    assert ev == []
    assert a.utterance_id is None
    assert a.cancelled_audio_drops == 1

    # New response resp-2 clears cancellation guard and plays normally
    t[0] = 1800.0
    a.on_server_message({"type": "response.output_audio.delta", "delta": "CCC=", "response_id": "resp-2"})
    assert ev == [
        {"type": "tts.start", "utterance_id": "resp-2"},
        {"type": "tts.chunk_played", "utterance_id": "resp-2"},
    ]
    assert a.utterance_id == "resp-2"

    # Server-VAD speech_started barge-in also drops trailing audio for cancelled resp-2
    t[0] = 2500.0
    assert a.on_server_message({"type": "input_audio_buffer.speech_started"}) == [{"type": "response.cancel"}]
    ev.clear()
    a.on_server_message({"type": "response.output_audio.delta", "delta": "DDD=", "response_id": "resp-2"})
    assert ev == []
    assert a.utterance_id is None
    assert a.cancelled_audio_drops == 2


def test_cycle617_stale_response_done_and_untagged_cancelled_audio_guards():
    ev: list[dict] = []
    t = [1000.0]
    a = XaiRealtimeAdapter(emit=ev.append, clock_ms=lambda: t[0])

    # 1. Stale response.cancelled / response.done (top-level or nested response.id) for resp-1
    #    must NOT kill active resp-2 or clobber a pending turn's v2v clock.
    a.on_server_message({"type": "input_audio_buffer.speech_stopped"})
    t[0] = 1150.0
    a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA=", "response_id": "resp-1"})
    assert a.utterance_id == "resp-1"
    t[0] = 1600.0
    assert a.on_speak_event({"type": "bargein", "tts_utterance_id": "resp-1"}) == [{"type": "response.cancel"}]
    assert a.utterance_id is None

    # Turn 2 speech_stopped starts v2v clock before delayed response.cancelled for resp-1 arrives
    t[0] = 1700.0
    a.on_server_message({"type": "input_audio_buffer.speech_stopped"})
    ev.clear()
    a.on_server_message({"type": "response.cancelled", "response": {"id": "resp-1"}})
    assert ev == []
    assert a.speech_end_ms == 1700.0 and a._await_first_audio is True

    # Turn 2 resp-2 starts playing and records valid v2v latency (1950 - 1700 = 250 ms)
    t[0] = 1950.0
    a.on_server_message({"type": "response.output_audio.delta", "delta": "BBB=", "response_id": "resp-2"})
    assert a.utterance_id == "resp-2"
    assert a.v2v_ms[-1] == 250
    ev.clear()

    # Delayed response.done for resp-1 must NOT kill active resp-2
    a.on_server_message({"type": "response.done", "response": {"id": "resp-1"}})
    assert ev == []
    assert a.utterance_id == "resp-2"

    # Matching response.done for resp-2 ends resp-2 cleanly
    a.on_server_message({"type": "response.done", "response": {"id": "resp-2"}})
    assert ev == [{"type": "tts.end", "utterance_id": "resp-2"}]
    assert a.utterance_id is None

    # 2. Untagged audio delta after barge-in on an untagged stream must be dropped until new turn/response
    ev.clear()
    t[0] = 3000.0
    a.on_server_message({"type": "response.output_audio.delta", "delta": "CCC="})
    assert a.utterance_id is not None
    untagged_id = a.utterance_id
    t[0] = 3600.0
    assert a.on_server_message({"type": "input_audio_buffer.speech_started"}) == [{"type": "response.cancel"}]
    ev.clear()
    drops_before = a.cancelled_audio_drops
    a.on_server_message({"type": "response.output_audio.delta", "delta": "DDD="})
    assert ev == []
    assert a.utterance_id is None
    assert a.cancelled_audio_drops == drops_before + 1
    assert untagged_id.startswith("utt-")

    # Once a new turn starts (speech_stopped), untagged audio plays normally again
    t[0] = 3900.0
    a.on_server_message({"type": "input_audio_buffer.speech_stopped"})
    t[0] = 4100.0
    a.on_server_message({"type": "response.output_audio.delta", "delta": "EEE="})
    assert a.utterance_id is not None and a.utterance_id != untagged_id
    assert [e["type"] for e in ev] == ["tts.start", "tts.chunk_played"]


def test_xai_adapter_out_of_order_cancelled_audio_and_emit_failure_reset():
    # 1. Late out-of-order audio delta for cancelled resp-1 arriving AFTER resp-2 started
    # must be dropped without killing active resp-2.
    ev: list[dict] = []
    t = [1000.0]
    a = XaiRealtimeAdapter(emit=ev.append, clock_ms=lambda: t[0])
    a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA=", "response_id": "resp-1"})
    assert a.utterance_id == "resp-1"
    t[0] = 1600.0
    assert a.on_server_message({"type": "input_audio_buffer.speech_started"}) == [{"type": "response.cancel"}]
    t[0] = 1700.0
    a.on_server_message({"type": "input_audio_buffer.speech_stopped"})
    t[0] = 1850.0
    a.on_server_message({"type": "response.output_audio.delta", "delta": "BBB=", "response_id": "resp-2"})
    assert a.utterance_id == "resp-2"
    ev.clear()
    drops_before = a.cancelled_audio_drops

    # Out-of-order late audio delta for cancelled resp-1 must NOT kill resp-2
    a.on_server_message({"type": "response.output_audio.delta", "delta": "STALE=", "response_id": "resp-1"})
    assert ev == []
    assert a.utterance_id == "resp-2"
    assert a.cancelled_audio_drops == drops_before + 1

    # 2. If emit() raises during reset(emit_tts_end=True), all session state is still cleared
    fail_on_end = [False]

    def flaky_emit(e: dict) -> None:
        if fail_on_end[0] and e.get("type") == "tts.end":
            raise RuntimeError("transient emit error")
        ev.append(e)

    b = XaiRealtimeAdapter(emit=flaky_emit, clock_ms=lambda: t[0])
    b.on_server_message({"type": "input_audio_buffer.speech_stopped"})
    b.on_server_message({"type": "response.output_audio.delta", "delta": "CCC=", "response_id": "resp-3"})
    assert b.utterance_id == "resp-3" and b.announced is True
    fail_on_end[0] = True
    try:
        b.reset(emit_tts_end=True)
        assert False, "expected RuntimeError from flaky_emit"
    except RuntimeError:
        pass
    assert b.utterance_id is None
    assert b.speaking_started_at_ms is None
    assert b.speech_end_ms is None
    assert b._await_first_audio is False
    assert b._cancelled_response_id is None
    assert b._recent_cancelled_ids == []
    assert b.announced is False


def test_cycle643_bus_vad_speech_start_clears_stale_turn_clock_when_idle():
    a, ev, c = _mk()
    # Prior turn ended speech at t=1000, no reply arrived
    assert a.on_speak_event({"type": "vad.speech_end"}) == []
    assert a.speech_end_ms == 1000.0
    assert a._await_first_audio is True
    # New user speech starts while idle: stale speech_end_ms / _await_first_audio cleared
    c.t = 3500.0
    assert a.on_speak_event({"type": "vad.speech_start"}) == []
    assert a.speech_end_ms is None
    assert a._await_first_audio is False
    # Subsequent partial during new turn does not inherit bogus 2500ms latency from prior turn
    a.on_server_message({"type": "conversation.item.input_audio_transcription.delta", "delta": "hey"})
    assert ev[-1] == {"type": "stt.partial", "text": "hey", "latency_ms": 0}
    # While assistant is actively playing, vad.speech_start does NOT clobber active utterance
    a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA=", "response_id": "r1"})
    assert a.utterance_id == "r1"
    assert a.on_speak_event({"type": "vad.speech_start"}) == []
    assert a.utterance_id == "r1"


def test_cycle682_decide_parity_synthetic_done_and_tts_start_emit_rollback():
    # 1. decide_barge_in_cutoff matches barge-in.ts: guard_ms == 0 skips echo guard
    # even with non-finite/regressed now_ms; non-bool assistant_playing/cancel_allowed rejected.
    d_zero_guard = decide_barge_in_cutoff(True, 1000.0, float("nan"), True, echo_guard_ms=0)
    assert d_zero_guard == {"cut": True, "send_cancel": True, "reason": "speech_started"}
    d_nonbool_play = decide_barge_in_cutoff("true", 1000.0, 2000.0, True)  # type: ignore[arg-type]
    assert d_nonbool_play["reason"] == "idle"
    d_nonbool_cancel = decide_barge_in_cutoff(True, 1000.0, 2000.0, "true")  # type: ignore[arg-type]
    assert d_nonbool_cancel["reason"] == "budget_exhausted"

    # 2. Un-ID'd audio deltas create synthetic utt-N; response.done with server response.id
    # ends the synthetic utterance (unless response.id is a known previously-cancelled response).
    a, ev, c = _mk()
    a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA=", "response_id": "resp-old"})
    c.t += 500
    assert a.on_server_message({"type": "input_audio_buffer.speech_started"}) == [{"type": "response.cancel"}]
    c.t += 100
    a.on_server_message({"type": "input_audio_buffer.speech_stopped"})
    c.t += 120
    # New turn arrives without response_id on delta -> synthetic utt-2
    a.on_server_message({"type": "response.output_audio.delta", "delta": "BBB="})
    assert a.utterance_id == "utt-2"
    ev.clear()
    # Late response.done for previously cancelled resp-old must NOT end active synthetic utt-2
    a.on_server_message({"type": "response.done", "response": {"id": "resp-old"}})
    assert a.utterance_id == "utt-2"
    assert ev == []
    # Real response.done for the active synthetic turn carries server response.id -> ends utt-2
    a.on_server_message({"type": "response.done", "response": {"id": "resp-new"}})
    assert a.utterance_id is None
    assert ev == [{"type": "tts.end", "utterance_id": "utt-2"}]

    # 3. If emit() raises during tts.start, adapter rolls back utterance state cleanly
    ev3: list[dict] = []
    fail_once = [True]

    def flaky_start(e: dict) -> None:
        if e.get("type") == "tts.start" and fail_once[0]:
            fail_once[0] = False
            raise RuntimeError("emit failed on tts.start")
        ev3.append(e)

    b = XaiRealtimeAdapter(emit=flaky_start, clock_ms=c)
    b.on_server_message({"type": "input_audio_buffer.speech_stopped"})
    c.t += 80
    try:
        b.on_server_message({"type": "response.output_audio.delta", "delta": "CCC=", "response_id": "resp-3"})
        assert False, "expected RuntimeError"
    except RuntimeError:
        pass
    assert b.utterance_id is None
    assert b.speaking_started_at_ms is None
    assert b._await_first_audio is True
    # Subsequent delta cleanly emits tts.start and tts.chunk_played
    b.on_server_message({"type": "response.output_audio.delta", "delta": "DDD=", "response_id": "resp-3"})
    assert b.utterance_id == "resp-3"
    assert [e["type"] for e in ev3] == ["pipeline.mode", "tts.start", "tts.chunk_played"]
def test_cycle714_adapter_bounds_and_whitespace_audio_delta_guards():
    from adapter import _MAX_TEXT_CHARS, _MAX_UTTERANCE_ID_CHARS

    a, ev, c = _mk()
    # 1. Oversized response_id / response.id falls back to synthetic utt-<seq>
    oversized_id = "r" * (_MAX_UTTERANCE_ID_CHARS + 50)
    a.on_server_message({"type": "response.output_audio.delta", "delta": "AAA=", "response_id": oversized_id})
    assert a.utterance_id == "utt-1"
    assert {"type": "tts.start", "utterance_id": "utt-1"} in ev

    # 2. Oversized bargein tts_utterance_id is treated as stale without cutting active utterance
    assert a.on_speak_event({"type": "bargein", "tts_utterance_id": oversized_id}) == []
    assert a.stale_bargeins == 1
    assert a.utterance_id == "utt-1"

    # 3. Whitespace-only audio delta is ignored without emitting chunks
    ev.clear()
    a.on_server_message({"type": "response.output_audio.delta", "delta": "   \t\n  ", "response_id": "r-ws"})
    assert ev == []

    # 4. Oversized STT partial and final texts are clamped to _MAX_TEXT_CHARS
    huge = "x" * (_MAX_TEXT_CHARS + 1000)
    a.on_server_message({"type": "conversation.item.input_audio_transcription.delta", "delta": huge})
    assert ev[-1]["type"] == "stt.partial"
    assert len(ev[-1]["text"]) == _MAX_TEXT_CHARS

    a.on_server_message({"type": STT_FINAL_T, "transcript": f"  {huge}  "})
    assert ev[-1]["type"] == "stt.final"
    assert len(ev[-1]["text"]) == _MAX_TEXT_CHARS


def test_cycle724_control_char_ids_malformed_done_and_untagged_emit_cleanup():
    from adapter import _MAX_UTTERANCE_ID_CHARS

    a, ev, c = _mk()

    # 1. Control-char response_id falls back to valid nested response.id, or synthetic utt-<seq>
    a.on_server_message({
        "type": "response.output_audio.delta",
        "delta": "AAA=",
        "response_id": "bad\x00id",
        "response": {"id": "resp-clean"},
    })
    assert a.utterance_id == "resp-clean"

    # Control-char bargein tts_utterance_id is counted as stale without cutting active utterance
    assert a.on_speak_event({"type": "bargein", "tts_utterance_id": "resp-clean\n"}) == []
    assert a.on_speak_event({"type": "bargein", "tts_utterance_id": "resp-clean\x00"}) == []
    assert a.stale_bargeins == 2
    assert a.utterance_id == "resp-clean"

    # 2. Malformed explicit response_id / response.id on response.done / response.cancelled
    # must NOT act as an untagged wildcard and kill an active utterance
    ev.clear()
    oversized = "r" * (_MAX_UTTERANCE_ID_CHARS + 10)
    a.on_server_message({"type": "response.done", "response_id": oversized})
    a.on_server_message({"type": "response.done", "response_id": "bad\r\nid"})
    a.on_server_message({"type": "response.cancelled", "response": {"id": "bad\x1bid"}})
    a.on_server_message({"type": "response.done", "response_id": "   "})
    a.on_server_message({"type": "response.done", "response_id": 42})
    assert a.utterance_id == "resp-clean"
    assert ev == []

    # Both top-level and nested control-char IDs on audio delta fall back to synthetic utt-<seq>
    a.on_server_message({"type": "response.done", "response_id": "resp-clean"})
    assert a.utterance_id is None
    a.on_server_message({
        "type": "response.output_audio.delta",
        "delta": "BBB=",
        "response_id": "ctrl\x07id",
        "response": {"id": "ctrl\x7fid"},
    })
    assert a.utterance_id == "utt-2"

    # 3. Untagged response.done clears turn state BEFORE calling emit(tts.end) so an emit() error
    # cannot leak stale speech_end_ms / _await_first_audio / _cancelled_response_id
    ev2: list[dict] = []
    fail_end = [False]

    def flaky_emit(e: dict) -> None:
        if fail_end[0] and e.get("type") == "tts.end":
            raise RuntimeError("emit failed on untagged done")
        ev2.append(e)

    b = XaiRealtimeAdapter(emit=flaky_emit, clock_ms=c)
    b.on_server_message({"type": "input_audio_buffer.speech_stopped"})
    b.on_server_message({"type": "response.output_audio.delta", "delta": "CCC="})
    assert b.utterance_id == "utt-1"
    assert b.speech_end_ms is not None
    b._cancelled_response_id = "stale-prev"
    fail_end[0] = True
    try:
        b.on_server_message({"type": "response.done"})
        assert False, "expected RuntimeError from flaky_emit"
    except RuntimeError:
        pass
    assert b.utterance_id is None
    assert b.speech_end_ms is None
    assert b._await_first_audio is False
    assert b._cancelled_response_id is None


def test_cycle740_adapter_mapping_inputs_and_main_guards(monkeypatch):
    """Cycle 740: XaiRealtimeAdapter accepts read-only Mapping payloads and main() guards argv/ok."""
    from types import MappingProxyType
    import adapter as adapter_mod

    events: list[dict] = []
    t = [1000.0]
    a = XaiRealtimeAdapter(emit=events.append, clock_ms=lambda: t[0])

    # Nested MappingProxyType for response.id extraction
    a.on_server_message(MappingProxyType({"type": "input_audio_buffer.speech_stopped"}))
    t[0] = 1120.0
    a.on_server_message(
        MappingProxyType(
            {
                "type": "response.output_audio.delta",
                "delta": "AAAA",
                "response": MappingProxyType({"id": "resp-ro-1"}),
            }
        )
    )
    assert a.utterance_id == "resp-ro-1"

    # Read-only MappingProxyType bargein event cancels active utterance
    cancel_msgs = a.on_speak_event(
        MappingProxyType({"type": "bargein", "tts_utterance_id": "resp-ro-1"})
    )
    assert cancel_msgs == [{"type": "response.cancel"}]
    assert a.utterance_id is None

    # CLI main() rejects str/bytes argv and enforces strict ok is True
    for bad_argv in ("--dry-construct", b"--dry-construct", bytearray(b"--dry-construct"), memoryview(b"--dry-construct")):
        assert adapter_mod.main(bad_argv) == 2

    monkeypatch.setattr(adapter_mod, "dry_construct", lambda: {"ok": "yes"})
    assert adapter_mod.main(["--dry-construct"]) == 1

    monkeypatch.setattr(adapter_mod, "dry_construct", lambda: {"ok": True})
    assert adapter_mod.main(["--dry-construct"]) == 0
