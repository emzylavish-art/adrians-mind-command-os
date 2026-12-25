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
from typing import Any, Iterable, Sequence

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


def extract_reply(resp: Any) -> str:
    if not isinstance(resp, dict):
        raise ValueError(f"LLM response must be a dict, got {type(resp).__name__}")
    choices = resp.get("choices")
    if not isinstance(choices, list) or not choices:
        raise ValueError("LLM response missing non-empty 'choices'")
    first = choices[0]
    if not isinstance(first, dict) or not isinstance(first.get("message"), dict):
        raise ValueError("LLM response choice missing 'message' dict")
    content = first["message"].get("content")
    if not isinstance(content, str):
        raise ValueError(f"LLM message content must be str, got {type(content).__name__}")
    return content.strip()


def run_variants(
    llm: Any,
    system_prompt: str,
    variants: Sequence[str] | Iterable[str] = VARIANTS,
    max_tokens: int = 48,
) -> dict[str, str]:
    if not callable(getattr(llm, "create_chat_completion", None)):
        raise ValueError("llm must provide a callable create_chat_completion method")
    if not isinstance(system_prompt, str) or not system_prompt.strip():
        raise ValueError("system_prompt must be a non-empty string")
    if isinstance(max_tokens, bool) or not isinstance(max_tokens, int) or max_tokens <= 0:
        raise ValueError(f"max_tokens must be a positive int, got {max_tokens!r}")
    if isinstance(variants, (str, bytes, bytearray, memoryview)):
        raise ValueError("variants must be a sequence of non-empty strings, not str/bytes")
    try:
        variant_list = tuple(variants)
    except TypeError as e:
        raise ValueError(f"variants must be an iterable of non-empty strings, got {variants!r}") from e
    if not variant_list:
        raise ValueError("variants must not be empty")
    for v in variant_list:
        if not isinstance(v, str) or not v.strip():
            raise ValueError(f"variant must be a non-empty string, got {v!r}")
    reset_fn = getattr(llm, "reset", None)
    set_cache_fn = getattr(llm, "set_cache", None)
    out: dict[str, str] = {}
    for v in variant_list:
        if callable(reset_fn):
            reset_fn()
        if callable(set_cache_fn):
            set_cache_fn(None)
        r = llm.create_chat_completion(
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": v},
            ],
            max_tokens=max_tokens,
            temperature=0,
        )
        out[v] = extract_reply(r)
    return out


def main() -> int:
    try:
        from local_llm import SYSTEM, load_llm, model_available
    except Exception as e:
        return skip(PROBE, f"llama-cpp-python not importable ({e!r})")
    if not model_available():
        return skip(PROBE, "GGUF model missing")
    try:
        llm = load_llm()
        out = run_variants(llm, SYSTEM, VARIANTS, max_tokens=48)
    except Exception as e:
        return fail(PROBE, f"{type(e).__name__}: {e}")
    return ok(
        PROBE,
        {},
        {
            "kind": "MEASURED LOCAL (real llama.cpp Qwen2.5-0.5B q4_k_m on box CPU, temperature 0)",
            "replies": out,
        },
    )


if __name__ == "__main__":
    raise SystemExit(main())
