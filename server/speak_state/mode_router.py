"""One Speak State bus subscription -> whichever pipeline.mode is active.

Targets are duck-typed so this module needs no pipecat import:
- pipecat / whisper_loop: a SpeakStateBridge (async handle_speak_event(event) -> bool).
- xai_realtime: an XaiRealtimeAdapter (sync on_speak_event(event) -> list of client
  messages, e.g. response.cancel), whose messages go to `send` (the live socket).

set_mode() announces pipeline.mode through `emit` and, if the outgoing mode was
speaking, cuts it first with a synthetic bargein so no reply keeps playing across
the switch. Events are handled one at a time in arrival order, so a bargein that
arrives right after a switch reaches the new active mode. Pure routing, no network.
"""

from __future__ import annotations

import inspect
from typing import Any, Callable, Optional

from speak_state_bridge import PIPELINE_MODES, mode_event


class SpeakModeRouter:
    def __init__(self, targets: dict[str, Any], mode: str,
                 emit: Callable[[dict[str, Any]], None] = lambda e: None,
                 send: Callable[[dict[str, Any]], None] = lambda m: None):
        for m in targets:
            if m not in PIPELINE_MODES:
                raise ValueError(f"unknown pipeline.mode {m!r}")
        if mode not in targets:
            raise ValueError(f"no target for mode {mode!r}")
        self.targets = targets
        self.mode = mode
        self.emit = emit
        self.send = send
        self.routed: dict[str, int] = {m: 0 for m in targets}
        self.switches = 0
        self.emit(mode_event(mode))

    async def _deliver(self, mode: str, event: dict[str, Any]) -> bool:
        target = self.targets[mode]
        self.routed[mode] += 1
        if hasattr(target, "handle_speak_event"):
            r = target.handle_speak_event(event)
            return bool(await r) if inspect.isawaitable(r) else bool(r)
        out = target.on_speak_event(event) or []
        for msg in out:
            self.send(msg)
        return any(m.get("type") == "response.cancel" for m in out)

    async def handle(self, event: dict[str, Any]) -> bool:
        """Route one bus event to the active mode. Returns True if it interrupted."""
        if event.get("type") == "pipeline.mode":
            await self.set_mode(event["mode"])
            return False
        return await self._deliver(self.mode, event)

    # SpeakStateBusFeeder calls bridge.handle_speak_event(); the router can stand in.
    handle_speak_event = handle

    async def set_mode(self, mode: str) -> Optional[bool]:
        if mode not in self.targets:
            raise ValueError(f"no target for mode {mode!r}")
        if mode == self.mode:
            return None
        cut = await self._deliver(self.mode, {"type": "bargein", "source": "mode_switch"})
        self.mode = mode
        self.switches += 1
        self.emit(mode_event(mode))
        return cut
