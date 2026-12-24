"""whisper_loop settings profile (VS_WHISPER_LOOP_PROFILE).

"fast" turns on prefix commit, the auto encoder window and the end-mark strip together
(measured in docs/voice/SPEAK_PATH_PLAN.md cycles 034 to 038). Unset or "default" leaves all
three off. An explicitly set individual variable always wins over the profile.
"""
from __future__ import annotations

import os

PROFILES = {
    "default": {},
    "fast": {"VS_WHISPER_PREFIX": "1", "VS_WHISPER_CHUNK": "auto", "VS_LLM_STRIP_END": "1"},
}


def setting(name: str, fallback: str = "") -> str:
    if not isinstance(name, str) or not name.strip():
        raise ValueError(f"setting name must be a non-empty string, got {name!r}")
    key = name.strip()
    if key in os.environ:
        return os.environ[key]
    raw_prof = os.environ.get("VS_WHISPER_LOOP_PROFILE")
    prof = raw_prof.strip().lower() if isinstance(raw_prof, str) else ""
    if not prof:
        prof = "default"
    if prof not in PROFILES:
        raise ValueError(f"unknown VS_WHISPER_LOOP_PROFILE {raw_prof!r}; expected one of {sorted(PROFILES)}")
    return PROFILES[prof].get(key, fallback)
