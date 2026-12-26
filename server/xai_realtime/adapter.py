"""xai_realtime mode adapter: xAI realtime server events -> Speak State PipelineInbound.

Mirrors main@a53ed1b src/lib/mind/voice-live/live-session.ts onMessage() event names and
barge-in.ts decideBargeInCutoff() (echo guard 400 ms). Pure mapping, no network, no secrets.
Uses mode_event/INBOUND_TYPES from the shared server/speak_state bridge contract.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import time
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any, Callable, Optional

_SPEAK_STATE_DIR = Path(__file__).resolve().parent.parent / "speak_state"
if str(_SPEAK_STATE_DIR) not in sys.path:
    sys.path.insert(0, str(_SPEAK_STATE_DIR))

from speak_state_bridge import INBOUND_TYPES, PIPELINE_MODES, mode_event  # noqa: E402

MODE = "xai_realtime"
BARGE_IN_ECHO_GUARD_MS = 400  # barge-in.ts @ a53ed1b
DEFAULT_MAX_V2V_SAMPLES = 4096
MAX_RECENT_CANCELLED_IDS = 16
_MAX_UTTERANCE_ID_CHARS = 256
_MAX_TEXT_CHARS = 32_768

AUDIO_DELTA = ("response.output_audio.delta", "response.audio.delta")
STT_PARTIAL = (
    "conversation.item.input_audio_transcription.delta",
    "conversation.item.input_audio_transcription.partial",
    "conversation.item.input_audio_transcription.updated",
    "input_audio_transcription.delta",
)
STT_FINAL = "conversation.item.input_audio_transcription.completed"


def _to_finite_float(value: Any) -> Optional[float]:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        f = float(value)
    except OverflowError:
        return None
    return f if math.isfinite(f) else None


def _is_finite_number(value: Any) -> bool:
    return _to_finite_float(value) is not None


def _has_control_chars(value: str) -> bool:
    return any(ord(ch) < 32 or ord(ch) == 127 for ch in value)


def _has_explicit_response_id(msg: Mapping[str, Any]) -> bool:
    if msg.get("response_id") is not None:
        return True
    resp = msg.get("response")
    return isinstance(resp, Mapping) and resp.get("id") is not None


def _extract_response_id(msg: Mapping[str, Any]) -> Optional[str]:
    raw_rid = msg.get("response_id")
    if isinstance(raw_rid, str) and not _has_control_chars(raw_rid):
        stripped = raw_rid.strip()
        if stripped and len(stripped) <= _MAX_UTTERANCE_ID_CHARS:
            return stripped
    resp = msg.get("response")
    if isinstance(resp, Mapping):
        nested = resp.get("id")
        if isinstance(nested, str) and not _has_control_chars(nested):
            stripped = nested.strip()
            if stripped and len(stripped) <= _MAX_UTTERANCE_ID_CHARS:
                return stripped
    return None


def decide_barge_in_cutoff(
    assistant_playing: bool,
    speaking_started_at_ms: Optional[float],
    now_ms: float,
    cancel_allowed: bool = True,
    echo_guard_ms: int = BARGE_IN_ECHO_GUARD_MS,
) -> dict[str, Any]:
    """Python port of decideBargeInCutoff (same order of checks, same reasons)."""
    if assistant_playing is not True:
        return {"cut": False, "send_cancel": False, "reason": "idle"}
    raw_guard = _to_finite_float(echo_guard_ms)
    guard_ms = max(0.0, raw_guard) if raw_guard is not None else float(BARGE_IN_ECHO_GUARD_MS)
    raw_started = _to_finite_float(speaking_started_at_ms)
    started = raw_started if raw_started is not None else 0.0
    if started > 0 and guard_ms > 0:
        now_f = _to_finite_float(now_ms)
        if now_f is None or now_f - started < guard_ms:
            return {"cut": False, "send_cancel": False, "reason": "echo_guard"}
    if cancel_allowed is not True:
        return {"cut": False, "send_cancel": False, "reason": "budget_exhausted"}
    return {"cut": True, "send_cancel": True, "reason": "speech_started"}


class XaiRealtimeAdapter:
    """Feed parsed realtime server messages; emits Speak State events and returns client
    messages to send back upstream (e.g. response.cancel on barge-in)."""

    def __init__(self, emit: Callable[[dict[str, Any]], None],
                 clock_ms: Callable[[], float] = lambda: time.monotonic() * 1000,
                 max_v2v_samples: int = DEFAULT_MAX_V2V_SAMPLES):
        if not callable(emit):
            raise ValueError("emit must be callable")
        if not callable(clock_ms):
            raise ValueError("clock_ms must be callable")
        if not (isinstance(max_v2v_samples, int) and not isinstance(max_v2v_samples, bool) and 0 < max_v2v_samples <= sys.maxsize):
            raise ValueError(f"max_v2v_samples must be a positive int, got {max_v2v_samples!r}")
        self.emit = emit
        self.clock_ms = clock_ms
        self.max_v2v_samples = max_v2v_samples
        self.utterance_seq = 0
        self.utterance_id: Optional[str] = None
        self._utterance_is_synthetic = False
        self.speaking_started_at_ms: Optional[float] = None
        self.speech_end_ms: Optional[float] = None
        self.announced = False
        self.v2v_ms: list[int] = []  # speech_stopped -> first reply audio, per turn
        self._await_first_audio = False
        self.stale_bargeins = 0
        self.bus_cancels = 0
        self._cancelled_response_id: Optional[str] = None
        self._recent_cancelled_ids: list[str] = []
        self.cancelled_audio_drops = 0

    def _now_ms(self) -> Optional[float]:
        try:
            now = self.clock_ms()
        except Exception:
            return None
        return _to_finite_float(now)

    def _mark_speech_end(self) -> None:
        now = self._now_ms()
        self.speech_end_ms = now
        self._await_first_audio = now is not None

    def announce_mode(self) -> None:
        emit = self.emit
        emit(mode_event(MODE))
        self.announced = True

    def _remember_cancelled(self, rid: Optional[str]) -> None:
        self._cancelled_response_id = rid
        if rid is not None:
            if rid in self._recent_cancelled_ids:
                self._recent_cancelled_ids.remove(rid)
            self._recent_cancelled_ids.append(rid)
            if len(self._recent_cancelled_ids) > MAX_RECENT_CANCELLED_IDS:
                del self._recent_cancelled_ids[:-MAX_RECENT_CANCELLED_IDS]

    def _forget_cancelled(self, rid: Optional[str]) -> None:
        if rid is not None:
            if self._cancelled_response_id == rid:
                self._cancelled_response_id = None
            try:
                self._recent_cancelled_ids.remove(rid)
            except ValueError:
                pass

    def reset(self, emit_tts_end: bool = False) -> None:
        """Clear per-session state on WebSocket disconnect/reconnect.

        Keeps utterance_seq monotonic and preserves cumulative telemetry (v2v_ms,
        stale_bargeins, bus_cancels). Clears announced so the reconnected session
        re-announces pipeline.mode on its next message or explicit announce_mode().
        """
        self.speech_end_ms = None
        self._await_first_audio = False
        self._cancelled_response_id = None
        self._recent_cancelled_ids.clear()
        self.announced = False
        if emit_tts_end and self.utterance_id:
            self._end_utterance()
        else:
            self.utterance_id = None
            self._utterance_is_synthetic = False
            self.speaking_started_at_ms = None

    def _stt_latency(self) -> int:
        start = _to_finite_float(self.speech_end_ms)
        if start is None:
            return 0
        now = self._now_ms()
        if now is None:
            return 0
        delta = now - start
        if not math.isfinite(delta) or delta <= 0.0:
            return 0
        return int(delta)

    def _end_utterance(self) -> None:
        uid = self.utterance_id
        self.utterance_id = None
        self._utterance_is_synthetic = False
        self.speaking_started_at_ms = None
        if uid:
            emit = self.emit
            emit({"type": "tts.end", "utterance_id": uid})

    def on_server_message(self, msg: Mapping[str, Any], cancel_allowed: bool = True) -> list[dict[str, Any]]:
        if not isinstance(msg, Mapping):
            return []
        if not self.announced:
            self.announce_mode()
        t = msg.get("type")
        if not isinstance(t, str):
            return []
        out: list[dict[str, Any]] = []
        if t == "input_audio_buffer.speech_started":
            now = self._now_ms()
            d = decide_barge_in_cutoff(
                self.utterance_id is not None,
                self.speaking_started_at_ms,
                now if now is not None else float("nan"),
                cancel_allowed,
            )
            if d["cut"]:
                self._remember_cancelled(self.utterance_id)
                self.speech_end_ms = None
                self._await_first_audio = False
                self._end_utterance()
                if d["send_cancel"]:
                    out.append({"type": "response.cancel"})
            elif self.utterance_id is None:
                self.speech_end_ms = None
                self._await_first_audio = False
        elif t == "input_audio_buffer.speech_stopped":
            self._cancelled_response_id = None
            self._mark_speech_end()
        elif t in STT_PARTIAL:
            raw_delta = msg.get("delta")
            raw_transcript = msg.get("transcript")
            text = raw_delta if isinstance(raw_delta, str) and raw_delta else (
                raw_transcript if isinstance(raw_transcript, str) else ""
            )
            if text:
                emit = self.emit
                emit({"type": "stt.partial", "text": text[:_MAX_TEXT_CHARS], "latency_ms": self._stt_latency()})
        elif t == STT_FINAL:
            raw_transcript = msg.get("transcript")
            text = raw_transcript.strip()[:_MAX_TEXT_CHARS] if isinstance(raw_transcript, str) else ""
            emit = self.emit
            emit({"type": "stt.final", "text": text, "latency_ms": self._stt_latency()})
        elif t in AUDIO_DELTA:
            delta = msg.get("delta")
            if isinstance(delta, str) and bool(delta) and not delta.isspace():
                rid = _extract_response_id(msg)
                if rid is not None and rid in self._recent_cancelled_ids:
                    self.cancelled_audio_drops += 1
                    return out
                if self._cancelled_response_id is not None:
                    if rid is None or rid == self._cancelled_response_id:
                        self.cancelled_audio_drops += 1
                        return out
                    self._cancelled_response_id = None
                if self.utterance_id is not None and rid is not None and rid != self.utterance_id:
                    self._end_utterance()
                if self.utterance_id is None:
                    self.utterance_seq += 1
                    uid = rid or f"utt-{self.utterance_seq}"
                    now = self._now_ms()
                    self.utterance_id = uid
                    self._utterance_is_synthetic = rid is None
                    self.speaking_started_at_ms = now
                    emit = self.emit
                    try:
                        emit({"type": "tts.start", "utterance_id": uid})
                    except Exception:
                        self.utterance_id = None
                        self._utterance_is_synthetic = False
                        self.speaking_started_at_ms = None
                        raise
                    start = _to_finite_float(self.speech_end_ms)
                    if self._await_first_audio and start is not None and now is not None:
                        delta = now - start
                        if math.isfinite(delta):
                            self.v2v_ms.append(max(0, int(delta)))
                            if len(self.v2v_ms) > self.max_v2v_samples:
                                del self.v2v_ms[:-self.max_v2v_samples]
                    self._await_first_audio = False
                emit_chunk = self.emit
                emit_chunk({"type": "tts.chunk_played", "utterance_id": self.utterance_id})
        elif t in ("response.done", "response.cancelled"):
            rid = _extract_response_id(msg)
            if rid is not None:
                is_known_cancelled = (
                    rid == self._cancelled_response_id or rid in self._recent_cancelled_ids
                )
                matches_active = self.utterance_id is not None and (
                    rid == self.utterance_id
                    or (self._utterance_is_synthetic and not is_known_cancelled)
                )
                if not matches_active:
                    self._forget_cancelled(rid)
                else:
                    self.speech_end_ms = None
                    self._await_first_audio = False
                    self._forget_cancelled(rid)
                    self._cancelled_response_id = None
                    self._end_utterance()
            elif not _has_explicit_response_id(msg):
                self.speech_end_ms = None
                self._await_first_audio = False
                self._cancelled_response_id = None
                self._end_utterance()
        return out

    def on_speak_event(self, event: Mapping[str, Any]) -> list[dict[str, Any]]:
        """Speak State bus -> live session (same rules as the pipecat/whisper_loop bridge).

        A bargein while a reply is playing ends the utterance and returns response.cancel
        to send upstream. Speak State already decided it is a barge-in, so the server-VAD
        echo guard does not apply here. A bargein naming a tts_utterance_id other than the
        playing one is stale and ignored. vad.speech_end starts the STT/v2v clock.
        """
        if not isinstance(event, Mapping):
            return []
        t = event.get("type")
        if t == "vad.speech_start":
            if self.utterance_id is None:
                self.speech_end_ms = None
                self._await_first_audio = False
            return []
        if t == "vad.speech_end":
            self._cancelled_response_id = None
            self._mark_speech_end()
            return []
        if t != "bargein" or self.utterance_id is None:
            return []
        target = event.get("tts_utterance_id")
        if target is not None:
            if (
                not isinstance(target, str)
                or _has_control_chars(target)
                or len(target.strip()) > _MAX_UTTERANCE_ID_CHARS
                or target.strip() != self.utterance_id
            ):
                self.stale_bargeins += 1
                return []
        self._remember_cancelled(self.utterance_id)
        self.speech_end_ms = None
        self._await_first_audio = False
        self.bus_cancels += 1
        self._end_utterance()
        return [{"type": "response.cancel"}]


def dry_construct() -> dict[str, Any]:
    events: list[dict[str, Any]] = []
    a = XaiRealtimeAdapter(emit=events.append)
    a.announce_mode()
    return {
        "ok": events == [mode_event(MODE)] and MODE in PIPELINE_MODES
        and all(e["type"] in INBOUND_TYPES for e in events),
        "mode": MODE,
        "adapter": "XaiRealtimeAdapter",
        "bridge_mode_announce": events[0],
        "echo_guard_ms": BARGE_IN_ECHO_GUARD_MS,
        "source": "main@a53ed1b voice-live/live-session.ts + barge-in.ts",
        "no_disk_speak_step": True,
        "note": "mapping only; live socket needs XAI_VOICE_API_KEY",
    }


def main(argv: Sequence[str] | None = None) -> int:
    if isinstance(argv, (str, bytes, bytearray, memoryview)):
        print("usage: adapter.py [--dry-construct] (argv must be a sequence of args, not str/bytes)", file=sys.stderr)
        return 2
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-construct", action="store_true")
    if ap.parse_args(list(argv) if argv is not None else None).dry_construct:
        r = dry_construct()
        print(json.dumps(r, indent=2, allow_nan=False))
        return 0 if isinstance(r, Mapping) and r.get("ok") is True else 1
    ap.print_help()
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
