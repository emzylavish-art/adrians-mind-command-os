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


def _boost_log(msg: str) -> None:
    try:
        from loguru import logger

        logger.debug(f"VS-VADBOOST {msg}")
    except Exception:  # noqa: BLE001
        pass


def _note_early_start(vad, st, normal_start):
    """Cycle 880: log when a turn starts inside the window with fewer frames than normal (START_FRAMES credit)."""
    from pipecat.audio.vad.vad_analyzer import VADState

    prev = getattr(vad, "_vs_prev_state", None)
    vad._vs_prev_state = st
    eff = getattr(vad, "_vad_start_frames", None)
    if st == VADState.SPEAKING and prev in (VADState.QUIET, VADState.STARTING, None) and normal_start and eff and eff < normal_start:
        stats["early_starts"] = stats.get("early_starts", 0) + 1
        _boost_log(f"early_start frames={eff}/{normal_start} n={stats['early_starts']}")
        vad._vs_cf = [normal_start - eff, normal_start, eff]  # cycle 882: frames the baseline still needed
    return st


def _cf_track(vad, st) -> None:
    """Cycle 882: counterfactual credit for an early start. pipecat moves SPEAKING -> STOPPING on the first
    non-speech frame, and a baseline STARTING run resets to QUIET on that same frame. So if the state stays
    SPEAKING for the (normal - eff) frames after the early start, the baseline would also have started
    (latency gain only); if it leaves SPEAKING first, the baseline start attempt would have reset (rescue).
    Caveat: frames after the window use the normal threshold, which the in-window baseline would not."""
    from pipecat.audio.vad.vad_analyzer import VADState

    cf = getattr(vad, "_vs_cf", None)
    if cf is None:
        return
    if st == VADState.SPEAKING:
        cf[0] -= 1
        if cf[0] <= 0:
            vad._vs_cf = None
            stats["early_start_latency_only"] = stats.get("early_start_latency_only", 0) + 1
            _boost_log(f"early_start_cf baseline_would_start=1 frames_saved={cf[1] - cf[2]} n={stats['early_start_latency_only']}")
    else:
        vad._vs_cf = None
        stats["early_start_rescues"] = stats.get("early_start_rescues", 0) + 1
        _boost_log(f"early_start_cf baseline_would_start=0 rescue short_by={cf[0]} n={stats['early_start_rescues']}")


def boosted(base, conf_low: float, window_s: float, stop_secs: float | None = None, start_grace: bool = False,
            start_frames: int | None = None, smooth_start: float | None = None):
    """Wrap a VAD analyzer class: inside the window, use conf_low (only if lower) for the threshold.
    Cycle 852: if stop_secs is given (VS_VAD_BOOST_STOP_SECS, opt-in), also use that longer stop time
    inside the window, so a 3G dip early in the post-barge-in turn does not split it."""

    class BoostedVAD(base):  # type: ignore[misc, valid-type]
        def voice_confidence(self, buffer) -> float:
            # Cycle 878 (opt-in VS_VAD_BOOST_SMOOTH_START): inside the window, while QUIET/STARTING, a window whose
            # raw conf is under the threshold still counts as speech when the mean of the last 4 raw confs reaches
            # smooth_start. c877 replay: 3G-degraded post-barge-in speech oscillates around 0.55 and keeps resetting.
            # Cycle 914: Silero can return a numpy array; the f-string log below raised on ndarray.__format__
            # and the exception dropped the frame, so every smooth_window rescue failed. Coerce to float once.
            import numpy as _np

            raw = float(_np.asarray(super().voice_confidence(buffer), dtype=float).ravel()[0])
            if smooth_start is None:
                return raw
            h = self.__dict__.setdefault("_vs_conf_hist", [])
            h.append(raw)
            del h[:-4]
            if not getattr(self, "_vs_smooth_on", False) or len(h) < 4 or raw >= self._params.confidence:
                return raw
            from pipecat.audio.vad.vad_analyzer import VADState

            if self._vad_state in (VADState.QUIET, VADState.STARTING) and sum(h) / 4 >= smooth_start:
                stats["smooth_windows"] = stats.get("smooth_windows", 0) + 1
                _boost_log(f"smooth_window raw={raw:.2f} mean4={sum(h) / 4:.2f} n={stats['smooth_windows']}")  # cycle 880
                return self._params.confidence
            return raw

        def _run_analyzer(self, buffer: bytes):
            pending = getattr(self, "_vs_cf", None) is not None
            st = self._vs_run(buffer)
            if pending:
                _cf_track(self, st)
            return st

        def _vs_run(self, buffer: bytes):
            p = self._params
            normal = p.confidence
            if in_window(window_s):
                stats["boosted_windows"] += 1
                # Cycle 878 (opt-in VS_VAD_BOOST_START_FRAMES): fewer consecutive speech windows to start, window only.
                normal_start = getattr(self, "_vad_start_frames", None)
                if start_frames and normal_start and start_frames < normal_start:
                    self._vad_start_frames = start_frames
                self._vs_smooth_on = True
                normal_stop = getattr(self, "_vad_stop_frames", None)
                if stop_secs is not None and normal_stop and p.stop_secs > 0 and stop_secs > p.stop_secs:
                    self._vad_stop_frames = max(normal_stop, round(normal_stop * stop_secs / p.stop_secs))
                    stats["stop_boosted"] = stats.get("stop_boosted", 0) + 1
                if conf_low < normal:
                    p.confidence = conf_low
                try:
                    if not start_grace:
                        return _note_early_start(self, super()._run_analyzer(buffer), normal_start)
                    # Cycle 853 (opt-in VS_VAD_BOOST_START_GRACE=1): inside the window, a STARTING run that has
                    # reached >= 2 frames survives one sub-threshold frame (once per start attempt) instead of
                    # resetting to QUIET. c852 D r5 lost turn 3 to 4/6 and 5/6 aborts broken by single dips.
                    from pipecat.audio.vad.vad_analyzer import VADState

                    before = self._vad_state
                    cnt = getattr(self, "_vad_starting_count", 0)
                    st = super()._run_analyzer(buffer)
                    if before == VADState.STARTING and st == VADState.QUIET and cnt >= 2 and not getattr(self, "_vs_grace_used", False):
                        self._vad_state = VADState.STARTING
                        self._vad_starting_count = cnt
                        self._vs_grace_used = True
                        stats["start_graces"] = stats.get("start_graces", 0) + 1
                        try:
                            from loguru import logger

                            logger.debug(f"VS-VADBOOST start_grace kept={cnt}")
                        except Exception:  # noqa: BLE001
                            pass
                        return VADState.STARTING
                    if st != VADState.STARTING:
                        self._vs_grace_used = False
                    return _note_early_start(self, st, normal_start)
                finally:
                    p.confidence = normal
                    self._vs_smooth_on = False
                    if normal_start is not None:
                        self._vad_start_frames = normal_start
                    if normal_stop is not None:
                        self._vad_stop_frames = normal_stop
            return super()._run_analyzer(buffer)

    BoostedVAD.__name__ = f"Boosted{getattr(base, '__name__', 'VAD')}"
    return BoostedVAD
