"""Cycle 840: opt-in Silero VAD trace (VS_VAD_TRACE=1).

Wraps a VAD analyzer class so every analysis window records (wall time, confidence, volume).
On each SPEAKING->QUIET stop it logs the last windows, and on each STOPPING->SPEAKING recovery
it logs how close the stop came (stopping count vs frames needed), whether confidence or volume
caused the dip, and the largest wall-clock gap between windows (frame starvation under load).
Log only; no behaviour change.
"""

from __future__ import annotations

import collections
import time

import numpy as np

from loguru import logger

TRACE_LEN = 40
QUIET_EVERY = 31  # about 1 s of 32 ms windows


def _fmt(rows) -> str:
    return " ".join(f"{c:.2f}/{v:.2f}" for _, c, v in rows)


def summarize(rows, conf_thr: float, vol_thr: float) -> dict:
    """Pure helper (unit-tested): cause counts and max window gap for a trace slice."""
    low_c = sum(1 for _, c, _v in rows if c < conf_thr)
    low_v = sum(1 for _, c, v in rows if c >= conf_thr and v < vol_thr)
    gaps = [(b[0] - a[0]) * 1000.0 for a, b in zip(rows, rows[1:])]
    return {"n": len(rows), "low_conf": low_c, "low_vol_only": low_v, "gap_max_ms": round(max(gaps), 1) if gaps else 0.0}


ZF_MIN_RUN = 64  # cycle 906: exact-zero runs this long (4 ms at 16 kHz) are treated as seq-gap zero fill


def zero_fill_share(audio: bytes, min_run: int = ZF_MIN_RUN) -> float:
    """Cycle 906 (pure, unit-tested): share of PCM16 samples in runs of >= min_run exact zeros.
    ws_server._seq_unwrap fills lost uplink chunks with exact silence; real (noisy) speech almost never
    holds exact zero that long, so this marks windows the 3g UL drops chopped."""
    a = np.frombuffer(audio[: len(audio) // 2 * 2], dtype=np.int16)
    if a.size == 0:
        return 0.0
    z = np.concatenate(([0], (a == 0).astype(np.int8), [0]))
    d = np.diff(z)
    starts, ends = np.flatnonzero(d == 1), np.flatnonzero(d == -1)
    runs = ends - starts
    return float(runs[runs >= min_run].sum()) / float(a.size)


def traced(base):
    class TracedVAD(base):  # type: ignore[misc, valid-type]
        def __init__(self, *a, **kw):
            super().__init__(*a, **kw)
            self.vs_trace = collections.deque(maxlen=TRACE_LEN)
            self.vs_last_conf = 0.0
            self.vs_near_miss_max = 0
            self.vs_stops = 0
            self.vs_win = 0
            self.vs_zf = collections.deque(maxlen=TRACE_LEN)  # cycle 906: zero-fill share per window

        def voice_confidence(self, buffer) -> float:
            c = super().voice_confidence(buffer)
            try:
                self.vs_last_conf = float(np.asarray(c, dtype=float).reshape(-1)[0])
            except Exception:  # noqa: BLE001
                self.vs_last_conf = float("nan")
            return c

        def _get_smoothed_volume(self, audio: bytes) -> float:
            v = super()._get_smoothed_volume(audio)
            try:
                fv = float(np.asarray(v, dtype=float).reshape(-1)[0])
            except Exception:  # noqa: BLE001
                fv = float("nan")
            self.vs_trace.append((time.perf_counter(), self.vs_last_conf, fv))
            try:
                self.vs_zf.append(zero_fill_share(audio))
            except Exception:  # noqa: BLE001
                self.vs_zf.append(float("nan"))
            self.vs_win += 1
            return v

        def _run_analyzer(self, buffer: bytes):
            from pipecat.audio.vad.vad_analyzer import VADState

            before = self._vad_state
            stop_cnt = getattr(self, "_vad_stopping_count", 0)
            start_cnt = getattr(self, "_vad_starting_count", 0)
            n0 = len(self.vs_trace)
            w0 = self.vs_win
            st = super()._run_analyzer(buffer)
            need = getattr(self, "_vad_stop_frames", 0)
            p = self._params
            if before in (VADState.SPEAKING, VADState.STOPPING) and st == VADState.QUIET:
                self.vs_stops += 1
                rows = list(self.vs_trace)[-max(need + 6, 12):]
                s = summarize(rows[-need:] if need else rows, p.confidence, p.min_volume)
                logger.debug(f"VS-VADTRACE stop#{self.vs_stops} need={need} cause={s} trace(conf/vol)={_fmt(rows)}")
            elif before == VADState.STARTING and st == VADState.QUIET:
                # Cycle 849: a start that never reached start_frames (c849 lane B r8 lost turn 3 had ~3 s of
                # non-QUIET, non-started VAD right after the dt_fast barge-in with no trace output).
                self.vs_start_aborts = getattr(self, "vs_start_aborts", 0) + 1
                rows = list(self.vs_trace)[-max(start_cnt + 2, 4):]
                s = summarize(rows, p.confidence, p.min_volume)
                logger.debug(f"VS-VADTRACE start_abort#{self.vs_start_aborts} reached={start_cnt}/{getattr(self, '_vad_start_frames', 0)} conf_thr={p.confidence:.2f} cause={s} trace(conf/vol)={_fmt(rows)} zf={' '.join(f'{z:.2f}' for z in list(self.vs_zf)[-len(rows):])}")
            elif before == VADState.STOPPING and st == VADState.SPEAKING and stop_cnt > 0:
                self.vs_near_miss_max = max(self.vs_near_miss_max, stop_cnt)
                rows = list(self.vs_trace)[-(stop_cnt + 2):]
                s = summarize(rows, p.confidence, p.min_volume)
                logger.debug(f"VS-VADTRACE recover stopping={stop_cnt}/{need} near_miss_max={self.vs_near_miss_max} cause={s} new_windows={len(self.vs_trace) - n0}")
            # Cycle 840: while QUIET, summarize every QUIET_EVERY windows so a lost turn shows
            # whether Silero got frames at all and how high confidence/volume reached.
            if st == VADState.QUIET:
                self.vs_quiet_n = getattr(self, "vs_quiet_n", 0) + (self.vs_win - w0)
                if self.vs_quiet_n >= QUIET_EVERY:
                    rows = list(self.vs_trace)[-QUIET_EVERY:]
                    mc = max((c for _, c, _v in rows), default=0.0)
                    mv = max((v for _, _c, v in rows), default=0.0)
                    logger.debug(f"VS-VADTRACE quiet windows={self.vs_quiet_n} max_conf={mc:.2f} max_vol={mv:.2f} span_ms={(rows[-1][0] - rows[0][0]) * 1000.0 if rows else 0:.0f}")
                    self.vs_quiet_n = 0
            else:
                self.vs_quiet_n = 0
            return st

    TracedVAD.__name__ = f"Traced{base.__name__}"
    return TracedVAD
