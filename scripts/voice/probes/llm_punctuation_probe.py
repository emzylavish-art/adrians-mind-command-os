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
from collections.abc import Iterable, Mapping, Sequence
from typing import Any

sys.path.insert(0, os.path.dirname(__file__))
from _common import fail, ok, redact_secret, skip  # noqa: E402

PROBE = "llm_punctuation"
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "server/whisper_loop"))
VARIANTS = [
    "And so my fellow Americans ask not",
    "And so my fellow Americans ask not!",
    "And so my fellow Americans ask not.",
    "And so my fellow Americans. Ask not!",
]


def _has_disallowed_control_chars(text: str) -> bool:
    return any((ord(ch) < 32 and ch not in ("\n", "\r", "\t")) or ord(ch) == 127 for ch in text)


def extract_reply(resp: Any) -> str:
    if not isinstance(resp, Mapping):
        raise ValueError(f"LLM response must be a Mapping, got {type(resp).__name__}")
    choices = resp.get("choices")
    if isinstance(choices, (str, bytes, bytearray, memoryview)) or not isinstance(choices, Sequence) or not choices:
        raise ValueError("LLM response missing non-empty 'choices'")
    first = choices[0]
    if not isinstance(first, Mapping) or not isinstance(first.get("message"), Mapping):
        raise ValueError("LLM response choice missing 'message' mapping")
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
    if not isinstance(system_prompt, str) or not system_prompt.strip() or _has_disallowed_control_chars(system_prompt):
        raise ValueError("system_prompt must be a non-empty string without control characters")
    if isinstance(max_tokens, bool) or not isinstance(max_tokens, int) or max_tokens <= 0 or max_tokens > sys.maxsize:
        raise ValueError(f"max_tokens must be a positive int <= sys.maxsize, got {max_tokens!r}")
    if isinstance(variants, (str, bytes, bytearray, memoryview)):
        raise ValueError("variants must be a sequence of non-empty strings, not str/bytes")
    try:
        variant_list = tuple(variants)
    except TypeError as e:
        raise ValueError(f"variants must be an iterable of non-empty strings, got {variants!r}") from e
    if not variant_list:
        raise ValueError("variants must not be empty")
    for v in variant_list:
        if not isinstance(v, str) or not v.strip() or _has_disallowed_control_chars(v):
            raise ValueError(f"variant must be a non-empty string without control characters, got {v!r}")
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
        return skip(PROBE, redact_secret(f"llama-cpp-python not importable ({e!r})"))
    if not model_available():
        return skip(PROBE, "GGUF model missing")
    try:
        llm = load_llm()
        out = run_variants(llm, SYSTEM, VARIANTS, max_tokens=48)
    except Exception as e:
        return fail(PROBE, redact_secret(f"{type(e).__name__}: {e}"))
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
