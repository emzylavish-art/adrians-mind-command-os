#!/usr/bin/env python3
"""Does transcript punctuation alone change the local LLM reply? (no key, no network)

Feeds transcript variants of the probe clip straight to llama.cpp Qwen2.5-0.5B (same SYSTEM
prompt, temperature 0, max_tokens 48 as LocalLLM), cache cleared before each, and records the
reply. Deterministic at temperature 0, so one call per variant.
Run with server/pipecat/.venv/bin/python.
"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
from _common import fail, ok, skip  # noqa: E402

PROBE = "llm_punctuation"
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "server/whisper_loop"))
VARIANTS = [
    "And so my fellow Americans ask not",
    "And so my fellow Americans ask not!",
    "And so my fellow Americans ask not.",
    "And so my fellow Americans. Ask not!",
]


def main() -> int:
    try:
        from local_llm import SYSTEM, load_llm, model_available
    except Exception as e:
        return skip(PROBE, f"llama-cpp-python not importable ({e!r})")
    if not model_available():
        return skip(PROBE, "GGUF model missing")
    try:
        llm = load_llm()
        out = {}
        for v in VARIANTS:
            llm.reset()
            llm.set_cache(None)
            r = llm.create_chat_completion(messages=[{"role": "system", "content": SYSTEM},
                                                     {"role": "user", "content": v}],
                                           max_tokens=48, temperature=0)
            out[v] = r["choices"][0]["message"]["content"].strip()
    except Exception as e:
        return fail(PROBE, f"{type(e).__name__}: {e}")
    return ok(PROBE, {}, {"kind": "MEASURED LOCAL (real llama.cpp Qwen2.5-0.5B q4_k_m on box CPU, temperature 0)",
                          "replies": out})


if __name__ == "__main__":
    sys.exit(main())
