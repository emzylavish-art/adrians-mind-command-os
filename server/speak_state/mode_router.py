"""One Speak State bus subscription -> whichever pipeline.mode is active.

Targets are duck-typed so this module needs no pipecat import:
- pipecat / whisper_loop: a SpeakStateBridge (async handle_speak_event(event) -> bool).
- xai_realtime: an XaiRealtimeAdapter (sync on_speak_event(event) -> list of client
  messages, e.g. response.cancel), whose messages go to `send` (the live socket).

set_mode() announces pipeline.mode through `emit`, cuts the outgoing mode with a
synthetic bargein if it was speaking, and resets the outgoing target's per-session
state so stale STT/utterance clocks cannot leak across mode switches. reset() clears
per-session state across all targets on client disconnect/reconnect. Pure routing,
no network.
"""

from __future__ import annotations

import asyncio
import inspect
from collections.abc import Mapping
from typing import Any, Callable, Optional

from speak_state_bridge import PIPELINE_MODES, mode_event

_MAX_OUTBOUND_MSGS_PER_EVENT = 256
_MAX_COPY_DEPTH = 16


def _copy_payload(value: Any, depth: int = 0) -> Any:
    if depth >= _MAX_COPY_DEPTH:
        return value
    if isinstance(value, Mapping):
        return {k: _copy_payload(v, depth + 1) for k, v in value.items()}
    if isinstance(value, list):
        return [_copy_payload(v, depth + 1) for v in value]
    if isinstance(value, tuple):
        return tuple(_copy_payload(v, depth + 1) for v in value)
    if isinstance(value, set):
        return {_copy_payload(v, depth + 1) for v in value}
    return value


def _safe_close(obj: Any) -> None:
    close_fn = getattr(obj, "close", None)
    if callable(close_fn):
        try:
            close_fn()
        except Exception:
            pass





class SpeakModeRouter:
    def __init__(self, targets: Mapping[str, Any], mode: str,
                 emit: Callable[[dict[str, Any]], None] = lambda e: None,
                 send: Callable[[dict[str, Any]], None] = lambda m: None):
        if not isinstance(targets, Mapping):
            raise ValueError("targets must be a mapping from pipeline.mode to target")
        if not callable(emit):
            raise ValueError("emit must be callable")
        if not callable(send):
            raise ValueError("send must be callable")
        for m, target in targets.items():
            if not isinstance(m, str) or m not in PIPELINE_MODES:
                raise ValueError(f"unknown pipeline.mode {m!r}")
            if target is None:
                raise ValueError(f"target for mode {m!r} cannot be None")
        if not isinstance(mode, str) or mode not in targets:
            raise ValueError(f"no target for mode {mode!r}")
        self.targets = dict(targets)
        self.mode = mode
        self.emit = emit
        self.send = send
        self.routed: dict[str, int] = {m: 0 for m in self.targets}
        self.switches = 0
        self._switch_lock = asyncio.Lock()
        self._reset_gen = 0
        self.truncated_deliveries = 0
        self.reset_errors = 0
        self.emit(mode_event(mode))

    def announce_mode(self) -> None:
        """Emit the current pipeline.mode (e.g. on client connect/reconnect)."""
        emit = self.emit
        if callable(emit):
            emit(mode_event(self.mode))

    def reset(self, *, reannounce: bool = False) -> None:
        """Clear per-session state on every target on client disconnect/reconnect.

        Preserves the active mode and cumulative counters (routed, switches).
        Always attempts to reset every target even if one raises.
        """
        self._reset_gen += 1
        first_err: Optional[BaseException] = None
        seen_ids: set[int] = set()
        for target in self.targets.values():
            tid = id(target)
            if tid in seen_ids:
                continue
            seen_ids.add(tid)
            reset_fn = getattr(target, "reset", None)
            if callable(reset_fn):
                try:
                    reset_fn()
                except BaseException as exc:
                    if first_err is None:
                        first_err = exc
        if first_err is not None:
            raise first_err
        if reannounce:
            self.announce_mode()

    async def _deliver(self, mode: str, event: dict[str, Any]) -> bool:
        target = self.targets[mode]
        handler = getattr(target, "handle_speak_event", None)
        if callable(handler):
            gen = self._reset_gen
            self.routed[mode] += 1
            r = handler(_copy_payload(event))
            res = bool(await r) if inspect.isawaitable(r) else bool(r)
            return False if self._reset_gen != gen else res
        on_ev = getattr(target, "on_speak_event", None)
        if not callable(on_ev):
            raise ValueError(
                f"target for mode {mode!r} must provide handle_speak_event or on_speak_event"
            )
        gen = self._reset_gen
        self.routed[mode] += 1
        out = on_ev(_copy_payload(event))
        if inspect.isawaitable(out):
            out = await out
        if self._reset_gen != gen:
            _safe_close(out)
            return False
        if out is None:
            msgs: Any = ()
        elif isinstance(out, Mapping):
            msgs = (out,)
        elif isinstance(out, (str, bytes, bytearray, memoryview)):
            raise ValueError(
                f"on_speak_event for mode {mode!r} must return an iterable of messages, got {type(out).__name__}"
            )
        else:
            try:
                msgs = iter(out)
            except TypeError as exc:
                raise ValueError(
                    f"on_speak_event for mode {mode!r} must return an iterable of messages, got {type(out).__name__}"
                ) from exc
        cancelled = False
        sent_count = 0
        try:
            for msg in msgs:
                if sent_count >= _MAX_OUTBOUND_MSGS_PER_EVENT:
                    self.truncated_deliveries += 1
                    break
                sent_count += 1
                if self._reset_gen != gen:
                    return False
                is_cancel = isinstance(msg, Mapping) and msg.get("type") == "response.cancel"
                send_fn = self.send
                if callable(send_fn):
                    r = send_fn(_copy_payload(msg))
                    if inspect.isawaitable(r):
                        await r
                if self._reset_gen != gen:
                    return False
                if is_cancel:
                    cancelled = True
        finally:
            _safe_close(msgs)
        return False if self._reset_gen != gen else cancelled

    async def handle(self, event: Mapping[str, Any]) -> bool:
        """Route one bus event to the active mode. Returns True if it interrupted."""
        if not isinstance(event, Mapping):
            return False
        if event.get("type") == "pipeline.mode":
            await self.set_mode(event.get("mode"))  # type: ignore[arg-type]
            return False
        async with self._switch_lock:
            return await self._deliver(self.mode, event)

    # SpeakStateBusFeeder calls bridge.handle_speak_event(); the router can stand in.
    handle_speak_event = handle

    async def set_mode(self, mode: str) -> Optional[bool]:
        if not isinstance(mode, str) or mode not in self.targets:
            raise ValueError(f"no target for mode {mode!r}")
        async with self._switch_lock:
            if mode == self.mode:
                return None
            old_mode = self.mode
            old_target = self.targets[old_mode]
            deliver_exc: Optional[BaseException] = None
            try:
                cut = await self._deliver(old_mode, {"type": "bargein", "source": "mode_switch"})
            except BaseException as exc:
                deliver_exc = exc
                raise
            finally:
                reset_fn = getattr(old_target, "reset", None)
                if callable(reset_fn):
                    if deliver_exc is not None:
                        try:
                            reset_fn()
                        except Exception:
                            self.reset_errors += 1
                    else:
                        reset_fn()
            self.mode = mode
            self.switches += 1
            self.announce_mode()
            return cut
