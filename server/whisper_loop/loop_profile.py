"""whisper_loop settings profile (VS_WHISPER_LOOP_PROFILE).

"fast" turns on prefix commit, the auto encoder window and the end-mark strip together
(measured in docs/voice/SPEAK_PATH_PLAN.md cycles 034 to 038). "accurate" is "fast" plus the
base.en Whisper model and the 120 ms speculative tail with promote (measured in cycles 776 to 779:
WER 0/10 on JFK at ~406 ms VAD-stop-to-first-audio p50 vs intermittent tiny.en misses). Unset or "default" leaves all
three off. "shared_box" (cycle 822) caps llama.cpp/Piper threads at 2 each and whisper at 4 (cycle 918)
for boxes running more than one pipeline. An explicitly set individual variable always wins over the profile.
"""
from __future__ import annotations

import os
from collections.abc import Mapping
from types import MappingProxyType

_MAX_NAME_CHARS = 256
_MAX_VALUE_CHARS = 4096

PROFILES: Mapping[str, Mapping[str, str]] = MappingProxyType(
    {
        "default": MappingProxyType({}),
        "fast": MappingProxyType(
            {"VS_WHISPER_PREFIX": "1", "VS_WHISPER_CHUNK": "auto", "VS_LLM_STRIP_END": "1"}
        ),
        "accurate": MappingProxyType(
            {
                "VS_WHISPER_PREFIX": "1",
                "VS_WHISPER_CHUNK": "auto",
                "VS_LLM_STRIP_END": "1",
                "VS_WHISPER_MODEL": "base.en",
                "VS_WHISPER_SPEC_MS": "120",
                "VS_WHISPER_SPEC_PROMOTE": "1",
                # Cycle 930: hold the pending spec through short noise (cycles 927/928 opt-ins).
                # Quiet 2-lane A/B c929+c930 (n=90 STT turns/arm): spec misses 18 -> 1,
                # VAD-stop->first-audio p90 1200/1159 -> 776/807 ms, ok 36/36 both arms.
                "VS_WHISPER_SPEC_TAIL_MIN_VOICED_MS": "60",
                "VS_WHISPER_SPEC_RESUME_MIN_MS": "60",
            }
        ),
        # Cycle 822: thread caps for a box shared by more than one pipeline (cycle 821 A/B under
        # contention: capped 2/2/2 4/4 ALL_OK, max v2v 664 ms vs default 1/4 failed, max 4332 ms).
        # Cycle 918: whisper cap raised 2 -> 4 (4-lane paired fresh seeds: STT p50 642 vs 835,
        # VAD-stop->first-audio p50 973 vs 1201, 24/24 ok both arms, LLM ttft max 460 vs 440).
        "shared_box": MappingProxyType(
            {"VS_WHISPER_THREADS": "4", "VS_LLM_THREADS": "2", "VS_TTS_THREADS": "2"}
        ),
    }
)


# Cycle 823: OpenMP spin-wait between two pipelines on one box caused 8-10 s llama.cpp prompt-eval
# stalls (9/117 LLM turns, lock wait ~0 ms). OMP_WAIT_POLICY=PASSIVE removed them (0/120, max eval 263 ms).
# libgomp reads this once at load, so it is set here at import time, before llama_cpp/ctranslate2 load;
# an explicit OMP_WAIT_POLICY in the environment still wins.
PROCESS_ENV: Mapping[str, Mapping[str, str]] = MappingProxyType(
    {"shared_box": MappingProxyType({"OMP_WAIT_POLICY": "PASSIVE"})}
)


def apply_process_env() -> None:
    raw = os.environ.get("VS_WHISPER_LOOP_PROFILE")
    prof = raw.strip().lower() if isinstance(raw, str) else ""
    for k, v in PROCESS_ENV.get(prof, {}).items():
        os.environ.setdefault(k, v)


apply_process_env()


def _has_control_chars(s: str) -> bool:
    return any(ord(ch) < 32 or ord(ch) == 127 for ch in s)


def setting(name: str, fallback: str = "") -> str:
    if not isinstance(name, str) or not name.strip():
        raise ValueError(f"setting name must be a non-empty string, got {name!r}")
    if _has_control_chars(name):
        raise ValueError("setting name must not contain ASCII control characters")
    key = name.strip()
    if len(key) > _MAX_NAME_CHARS:
        raise ValueError(f"setting name too long ({len(key)} > {_MAX_NAME_CHARS})")
    if not isinstance(fallback, str):
        raise TypeError(f"fallback must be a str, got {type(fallback).__name__}")
    if key in os.environ:
        val = os.environ[key]
        return val[:_MAX_VALUE_CHARS] if len(val) > _MAX_VALUE_CHARS else val
    raw_prof = os.environ.get("VS_WHISPER_LOOP_PROFILE")
    prof = raw_prof.strip().lower() if isinstance(raw_prof, str) else ""
    if not prof:
        prof = "default"
    if prof not in PROFILES:
        raise ValueError(f"unknown VS_WHISPER_LOOP_PROFILE {raw_prof!r}; expected one of {sorted(PROFILES)}")
    return PROFILES[prof].get(key, fallback)


# Cycle 806: opt-in per-stage trace (VS_STAGE_TRACE=1). Probes read STAGE_TRACE in-process to split
# STT final -> first audio into LLM start / first token / first clause / TTS start / TTS first audio.
STAGE_TRACE: list = []
_STAGE_TRACE_MAX = 4096


def stage_mark(kind: str, src_id: object = None) -> None:
    import time

    if (os.environ.get("VS_STAGE_LOG") or "").strip() == "1":
        # Cycle 821: stage marks to the log so probe .out files carry a per-stage timeline.
        from loguru import logger
        logger.debug(f"VS-STAGE {kind} src={src_id} t={time.perf_counter():.3f}")
    if (os.environ.get("VS_STAGE_TRACE") or "").strip() != "1" or len(STAGE_TRACE) >= _STAGE_TRACE_MAX:
        return

    STAGE_TRACE.append((time.perf_counter(), str(kind), src_id))
