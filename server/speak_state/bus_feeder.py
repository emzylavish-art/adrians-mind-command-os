"""Speak State bus -> running pipeline transport seam.

An asyncio consumer that takes Speak State events (dicts) from a queue fed by the
outside bus and hands them to SpeakStateBridge.handle_speak_event() (or a
SpeakModeRouter) while the pipeline runs. Each event may carry "t_enq" (feeder clock,
seconds) set by the producer; the feeder records enqueue-to-handled latency in ms.
Timings are in-process only (no network, no audio) and must be labelled that way.
"""

from __future__ import annotations

import asyncio
import time
from typing import Any, Callable, Optional

STOP = {"type": "__stop__"}


class SpeakStateBusFeeder:
    def __init__(self, bridge, clock: Callable[[], float] = time.perf_counter):
        self.bridge = bridge
        self.clock = clock
        self.queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self.handled = 0
        self.interrupts = 0
        self.dropped_on_reset = 0
        self.latencies_ms: list[float] = []

    def publish(self, event: dict[str, Any]) -> None:
        """Producer side (bus subscriber callback). Stamps the enqueue time."""
        ev = dict(event)
        ev.setdefault("t_enq", self.clock())
        self.queue.put_nowait(ev)

    def close(self) -> None:
        self.queue.put_nowait(dict(STOP))

    def reset(self, *, reset_bridge: bool = True) -> int:
        """Drain queued stale events on client disconnect and optionally reset bridge.

        Preserves any already-enqueued STOP sentinel so shutdown is never lost.
        Returns the number of non-STOP events dropped.
        """
        dropped = 0
        saw_stop = False
        while True:
            try:
                ev = self.queue.get_nowait()
            except asyncio.QueueEmpty:
                break
            if ev.get("type") == STOP["type"]:
                saw_stop = True
            else:
                dropped += 1
        if saw_stop:
            self.queue.put_nowait(dict(STOP))
        self.dropped_on_reset += dropped
        if reset_bridge:
            reset_fn = getattr(self.bridge, "reset", None)
            if callable(reset_fn):
                reset_fn()
        return dropped

    async def _next_event(self, until: Optional[asyncio.Event]) -> Optional[dict[str, Any]]:
        if until is None:
            return await self.queue.get()
        if until.is_set():
            return None
        get_task = asyncio.create_task(self.queue.get())
        stop_task = asyncio.create_task(until.wait())
        try:
            done, pending = await asyncio.wait(
                {get_task, stop_task}, return_when=asyncio.FIRST_COMPLETED
            )
            for t in pending:
                t.cancel()
            if pending:
                await asyncio.gather(*pending, return_exceptions=True)
            if stop_task in done and get_task not in done:
                return None
            return get_task.result()
        except BaseException:
            for t in (get_task, stop_task):
                if not t.done():
                    t.cancel()
            await asyncio.gather(get_task, stop_task, return_exceptions=True)
            raise

    async def run(self, until: Optional[asyncio.Event] = None) -> None:
        while True:
            ev = await self._next_event(until)
            if ev is None or ev.get("type") == STOP["type"]:
                return
            if await self.bridge.handle_speak_event(ev):
                self.interrupts += 1
            self.handled += 1
            if "t_enq" in ev:
                self.latencies_ms.append((self.clock() - ev["t_enq"]) * 1000.0)
