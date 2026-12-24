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
from typing import Any, Callable, Optional

from speak_state_bridge import PIPELINE_MODES, mode_event


class SpeakModeRouter:
    def __init__(self, targets: dict[str, Any], mode: str,
                 emit: Callable[[dict[str, Any]], None] = lambda e: None,
                 send: Callable[[dict[str, Any]], None] = lambda m: None):
        if not isinstance(targets, dict):
            raise ValueError("targets must be a dict mapping pipeline.mode to target")
        for m in targets:
            if m not in PIPELINE_MODES:
                raise ValueError(f"unknown pipeline.mode {m!r}")
        if mode not in targets:
            raise ValueError(f"no target for mode {mode!r}")
        self.targets = dict(targets)
        self.mode = mode
        self.emit = emit
        self.send = send
        self.routed: dict[str, int] = {m: 0 for m in self.targets}
        self.switches = 0
        self._switch_lock = asyncio.Lock()
        self.emit(mode_event(mode))

    def announce_mode(self) -> None:
        """Emit the current pipeline.mode (e.g. on client connect/reconnect)."""
        self.emit(mode_event(self.mode))

    def reset(self, *, reannounce: bool = False) -> None:
        """Clear per-session state on every target on client disconnect/reconnect.

        Preserves the active mode and cumulative counters (routed, switches).
        Always attempts to reset every target even if one raises.
        """
        first_err: Optional[BaseException] = None
        for target in self.targets.values():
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
        self.routed[mode] += 1
        if hasattr(target, "handle_speak_event"):
            r = target.handle_speak_event(event)
            return bool(await r) if inspect.isawaitable(r) else bool(r)
        out = target.on_speak_event(event) or []
        for msg in out:
            self.send(msg)
        return any(isinstance(m, dict) and m.get("type") == "response.cancel" for m in out)

    async def handle(self, event: dict[str, Any]) -> bool:
        """Route one bus event to the active mode. Returns True if it interrupted."""
        if not isinstance(event, dict):
            return False
        if event.get("type") == "pipeline.mode":
            await self.set_mode(event.get("mode"))  # type: ignore[arg-type]
            return False
        return await self._deliver(self.mode, event)

    # SpeakStateBusFeeder calls bridge.handle_speak_event(); the router can stand in.
    handle_speak_event = handle

    async def set_mode(self, mode: str) -> Optional[bool]:
        if mode not in self.targets:
            raise ValueError(f"no target for mode {mode!r}")
        async with self._switch_lock:
            if mode == self.mode:
                return None
            old_mode = self.mode
            old_target = self.targets[old_mode]
            try:
                cut = await self._deliver(old_mode, {"type": "bargein", "source": "mode_switch"})
            finally:
                reset_fn = getattr(old_target, "reset", None)
                if callable(reset_fn):
                    reset_fn()
            self.mode = mode
            self.switches += 1
            self.emit(mode_event(mode))
            return cut
