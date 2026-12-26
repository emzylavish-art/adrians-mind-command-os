"""Speak State bus -> running pipeline transport seam.

An asyncio consumer that takes Speak State events (dicts) from a queue fed by the
outside bus and hands them to SpeakStateBridge.handle_speak_event() (or a
SpeakModeRouter) while the pipeline runs. Each event may carry "t_enq" (feeder clock,
seconds) set by the producer; the feeder records enqueue-to-handled latency in ms.
Timings are in-process only (no network, no audio) and must be labelled that way.
"""

from __future__ import annotations

import asyncio
from collections import deque
from collections.abc import Mapping
import inspect
import math
import sys
import time
from typing import Any, Callable, Optional

STOP = {"type": "__stop__"}
DEFAULT_MAX_LATENCY_SAMPLES = 4096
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


def _is_pos_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 0 < value <= sys.maxsize


def _is_nonneg_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= sys.maxsize


def _safe_clock(clock: Callable[[], float]) -> Optional[float]:
    try:
        now = clock()
    except Exception:
        return None
    return _to_finite_float(now)


class SpeakStateBusFeeder:
    def __init__(
        self,
        bridge,
        clock: Callable[[], float] = time.perf_counter,
        max_latency_samples: int = DEFAULT_MAX_LATENCY_SAMPLES,
        max_queue_size: int = 0,
    ):
        if not callable(getattr(bridge, "handle_speak_event", None)):
            raise ValueError("bridge must provide a callable handle_speak_event")
        if not callable(clock):
            raise ValueError("clock must be callable")
        if not _is_pos_int(max_latency_samples):
            raise ValueError(
                f"max_latency_samples must be a positive int, got {max_latency_samples!r}"
            )
        if not _is_nonneg_int(max_queue_size):
            raise ValueError(
                f"max_queue_size must be a non-negative int, got {max_queue_size!r}"
            )
        self.bridge = bridge
        self.clock = clock
        self.max_latency_samples = max_latency_samples
        self.max_queue_size = max_queue_size
        self.queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=max_queue_size)
        self._requeued: deque[dict[str, Any]] = deque()
        self.handled = 0
        self.interrupts = 0
        self.dropped_on_reset = 0
        self.dropped_malformed = 0
        self.dropped_overflow = 0
        self.handler_errors = 0
        self.reset_errors = 0
        self.latencies_ms: list[float] = []
        self._reset_gen = 0

    def publish(self, event: Mapping[str, Any]) -> bool:
        """Producer side (bus subscriber callback). Stamps the enqueue time.

        Returns False and increments dropped_malformed if event is not a mapping
        or tries to spoof the internal STOP sentinel.
        """
        if not isinstance(event, Mapping) or event.get("type") == STOP["type"]:
            self.dropped_malformed += 1
            return False
        ev = _copy_payload(event)
        ev["_feeder_gen"] = self._reset_gen
        if "t_enq" not in ev:
            now = _safe_clock(self.clock)
            if now is not None:
                ev["t_enq"] = now
        if self.max_queue_size > 0 and self.queue.full():
            if not self._evict_oldest_non_stop():
                self.dropped_overflow += 1
                return False
        try:
            self.queue.put_nowait(ev)
        except asyncio.QueueFull:
            self.dropped_overflow += 1
            return False
        return True

    def _evict_oldest_non_stop(self) -> bool:
        """Drop the oldest non-STOP event from a full bounded queue, preserving STOP."""
        preserved_stops: list[dict[str, Any]] = []
        evicted = False
        while True:
            try:
                item = self.queue.get_nowait()
            except asyncio.QueueEmpty:
                break
            if isinstance(item, Mapping) and item.get("type") == STOP["type"]:
                preserved_stops.append(item)
            else:
                self.dropped_overflow += 1
                evicted = True
                break
        if preserved_stops:
            rest: list[dict[str, Any]] = []
            while True:
                try:
                    rest.append(self.queue.get_nowait())
                except asyncio.QueueEmpty:
                    break
            for s in preserved_stops:
                self.queue.put_nowait(s)
            for r in rest:
                self.queue.put_nowait(r)
        return evicted

    def close(self) -> None:
        if self.max_queue_size > 0 and self.queue.full():
            if not self._evict_oldest_non_stop():
                return
        try:
            self.queue.put_nowait(dict(STOP))
        except asyncio.QueueFull:
            pass

    def reset(self, *, reset_bridge: bool = True) -> int:
        """Drain queued stale events on client disconnect and optionally reset bridge.

        Preserves any already-enqueued STOP sentinel so shutdown is never lost.
        Returns the number of non-STOP events dropped.
        """
        self._reset_gen += 1
        dropped = 0
        saw_stop = False
        while self._requeued:
            ev = self._requeued.popleft()
            if isinstance(ev, Mapping) and ev.get("type") == STOP["type"]:
                saw_stop = True
            else:
                dropped += 1
        while True:
            try:
                ev = self.queue.get_nowait()
            except asyncio.QueueEmpty:
                break
            if isinstance(ev, Mapping) and ev.get("type") == STOP["type"]:
                saw_stop = True
            else:
                dropped += 1
        if saw_stop:
            try:
                self.queue.put_nowait(dict(STOP))
            except asyncio.QueueFull:
                pass
        self.dropped_on_reset += dropped
        if reset_bridge:
            reset_fn = getattr(self.bridge, "reset", None)
            if callable(reset_fn):
                try:
                    reset_fn()
                except Exception:
                    self.reset_errors += 1
        return dropped

    async def _next_event(self, until: Optional[asyncio.Event]) -> Optional[dict[str, Any]]:
        if until is not None and until.is_set():
            return None
        if self._requeued:
            return self._requeued.popleft()
        if until is None:
            return await self.queue.get()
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
            if stop_task in done:
                if get_task in done and not get_task.cancelled():
                    if get_task.exception() is None:
                        self._requeued.appendleft(get_task.result())
                return None
            return get_task.result()
        except BaseException:
            for t in (get_task, stop_task):
                if not t.done():
                    t.cancel()
            await asyncio.gather(get_task, stop_task, return_exceptions=True)
            if get_task.done() and not get_task.cancelled() and get_task.exception() is None:
                self._requeued.appendleft(get_task.result())
            raise

    async def run(self, until: Optional[asyncio.Event] = None) -> None:
        if until is not None and not (
            callable(getattr(until, "is_set", None)) and callable(getattr(until, "wait", None))
        ):
            raise ValueError("until must be an asyncio.Event-like object or None")
        while True:
            ev = await self._next_event(until)
            if ev is None:
                return
            if not isinstance(ev, Mapping):
                self.dropped_malformed += 1
                continue
            if ev.get("type") == STOP["type"]:
                return
            ev_gen = ev.pop("_feeder_gen", None)
            if ev_gen is not None and ev_gen != self._reset_gen:
                self.dropped_on_reset += 1
                continue
            gen = self._reset_gen
            t_enq = _to_finite_float(ev.get("t_enq"))
            handler = getattr(self.bridge, "handle_speak_event", None)
            if not callable(handler):
                self.handler_errors += 1
                continue
            try:
                res = handler(_copy_payload(ev))
                interrupted = bool(await res) if inspect.isawaitable(res) else bool(res)
            except Exception:
                self.handler_errors += 1
                continue
            self.handled += 1
            if self._reset_gen == gen:
                if interrupted:
                    self.interrupts += 1
                if t_enq is not None:
                    now = _safe_clock(self.clock)
                    if now is not None:
                        latency_ms = (now - t_enq) * 1000.0
                        if math.isfinite(latency_ms):
                            self.latencies_ms.append(max(0.0, latency_ms))
                            if len(self.latencies_ms) > self.max_latency_samples:
                                del self.latencies_ms[:-self.max_latency_samples]
