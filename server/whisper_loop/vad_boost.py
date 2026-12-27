"""Cycle 842: opt-in post-barge-in VAD confidence window (VS_VAD_BOOST_CONF, VS_VAD_BOOST_MS).

Cycle 841 measured the lost turn 3: right after a dt_fast acoustic barge-in, Silero confidence on
real user speech peaked at 0.65, under the 0.7 threshold, so the VAD never started. Lowering the
threshold everywhere (0.6) added echo false barge-ins. This lowers it only for a short window after
an acoustic barge-in, when the user is known to be talking. Default-on since cycle 846 (0.55 for 1.5 s); VS_VAD_BOOST_OFF=1 disables.
"""

from __future__ import annotations

import time

_last_bargein: float | None = None
stats = {"marks": 0, "boosted_windows": 0}


def mark_bargein(t: float | None = None) -> None:
    """Called by the acoustic barge-in path (ws_server AcousticBargeIn dt_fast)."""
    global _last_bargein
    _last_bargein = time.perf_counter() if t is None else t
    stats["marks"] += 1
    try:
        from loguru import logger

        logger.debug(f"VS-VADBOOST mark#{stats['marks']}")
    except Exception:  # noqa: BLE001
        pass


def reset() -> None:
    global _last_bargein
    _last_bargein = None
    stats["marks"] = 0
    stats["boosted_windows"] = 0


def in_window(window_s: float, now: float | None = None) -> bool:
    if _last_bargein is None or window_s <= 0:
        return False
    now = time.perf_counter() if now is None else now
    return 0.0 <= now - _last_bargein <= window_s


def boosted(base, conf_low: float, window_s: float):
    """Wrap a VAD analyzer class: inside the window, use conf_low (only if lower) for the threshold."""

    class BoostedVAD(base):  # type: ignore[misc, valid-type]
        def _run_analyzer(self, buffer: bytes):
            p = self._params
            normal = p.confidence
            if conf_low < normal and in_window(window_s):
                stats["boosted_windows"] += 1
                p.confidence = conf_low
                try:
                    return super()._run_analyzer(buffer)
                finally:
                    p.confidence = normal
            return super()._run_analyzer(buffer)

    BoostedVAD.__name__ = f"Boosted{getattr(base, '__name__', 'VAD')}"
    return BoostedVAD
