"""Pure Gemini REST mapping helpers; deliberately contains no key or network handling.

The caller would still need a separately reviewed transport, secret injection,
quota reservation/reconciliation, and provider-specific error policy.
"""
from __future__ import annotations

import math
import re
import uuid
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote


BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
MODEL_RE = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")


class GeminiMappingError(ValueError):
    """An unsupported or malformed request/response at the adapter boundary."""


def build_generate_content_request(
    model: str,
    messages: Any,
    *,
    stream: bool = False,
    temperature: float | None = None,
    max_tokens: int | None = None,
) -> tuple[str, dict[str, Any]]:
    """Map basic text-only chat messages to the documented Gemini REST schema.

    This builds data only. It never reads a key, opens a socket, or calls Google.
    System messages must precede conversational messages so prompt ordering is
    explicit and no system instruction is silently moved across user turns.
    """
    if not isinstance(model, str) or not MODEL_RE.fullmatch(model):
        raise GeminiMappingError("model must be a plain model identifier")
    if stream:
        raise GeminiMappingError("streaming is not implemented by this source-only mapper")
    if not isinstance(messages, list) or not messages or len(messages) > 64:
        raise GeminiMappingError("messages must be a non-empty list of at most 64 items")

    system_parts: list[dict[str, str]] = []
    contents: list[dict[str, Any]] = []
    saw_conversation = False
    for msg in messages:
        if not isinstance(msg, dict) or set(msg) != {"role", "content"}:
            raise GeminiMappingError("only role/content text messages are supported")
        role, text = msg["role"], msg["content"]
        if not isinstance(role, str) or role not in {"system", "user", "assistant"} or not isinstance(text, str):
            raise GeminiMappingError("only plain-text system, user, and assistant messages are supported")
        part = {"text": text}
        if role == "system":
            if saw_conversation:
                raise GeminiMappingError("system messages must precede user/assistant messages")
            system_parts.append(part)
        else:
            saw_conversation = True
            contents.append({"role": "model" if role == "assistant" else "user", "parts": [part]})
    if not contents:
        raise GeminiMappingError("at least one user or assistant message is required")

    body: dict[str, Any] = {"contents": contents}
    if system_parts:
        body["systemInstruction"] = {"parts": system_parts}
    generation: dict[str, Any] = {}
    if temperature is not None:
        if isinstance(temperature, bool) or not isinstance(temperature, (int, float)) or not math.isfinite(temperature) or not 0 <= temperature <= 2:
            raise GeminiMappingError("temperature must be a finite number from 0 to 2")
        generation["temperature"] = float(temperature)
    if max_tokens is not None:
        if isinstance(max_tokens, bool) or not isinstance(max_tokens, int) or not 1 <= max_tokens <= 1_000_000:
            raise GeminiMappingError("max_tokens must be an integer from 1 to 1000000")
        generation["maxOutputTokens"] = max_tokens
    if generation:
        body["generationConfig"] = generation

    url = f"{BASE_URL}/models/{quote(model, safe='')}:generateContent"
    return url, body


def normalize_generate_content_response(response: Any, requested_model: str) -> dict[str, Any]:
    """Normalize one native Gemini response into an OpenAI chat-completion shape."""
    if not isinstance(response, dict):
        raise GeminiMappingError("provider response must be an object")
    if not isinstance(requested_model, str) or not MODEL_RE.fullmatch(requested_model):
        raise GeminiMappingError("requested_model must be a plain model identifier")
    candidates = response.get("candidates", [])
    if not isinstance(candidates, list):
        raise GeminiMappingError("provider candidates must be a list")

    prompt_feedback = response.get("promptFeedback")
    blocked = isinstance(prompt_feedback, dict) and bool(prompt_feedback.get("blockReason"))
    text_chunks: list[str] = []
    finish_reason = "content_filter" if blocked else "stop"
    if candidates:
        candidate = candidates[0]
        if not isinstance(candidate, dict):
            raise GeminiMappingError("candidate must be an object")
        content = candidate.get("content", {})
        parts = content.get("parts", []) if isinstance(content, dict) else []
        if not isinstance(parts, list):
            raise GeminiMappingError("candidate parts must be a list")
        for part in parts:
            if isinstance(part, dict) and isinstance(part.get("text"), str):
                text_chunks.append(part["text"])
        raw_reason = candidate.get("finishReason", "STOP")
        if not isinstance(raw_reason, str):
            raise GeminiMappingError("finishReason must be a string")
        finish_reason = {
            "STOP": "stop",
            "MAX_TOKENS": "length",
            "SAFETY": "content_filter",
            "RECITATION": "content_filter",
        }.get(raw_reason, "stop")
    elif not blocked:
        raise GeminiMappingError("provider response contains no candidates and no block reason")

    usage = response.get("usageMetadata", {})
    if not isinstance(usage, dict):
        raise GeminiMappingError("usageMetadata must be an object")
    prompt_tokens = _nonnegative_int(usage.get("promptTokenCount", 0), "promptTokenCount")
    completion_tokens = _nonnegative_int(usage.get("candidatesTokenCount", 0), "candidatesTokenCount")
    total_tokens = _nonnegative_int(usage.get("totalTokenCount", prompt_tokens + completion_tokens), "totalTokenCount")
    provider_id = response.get("responseId")
    if provider_id is not None and not isinstance(provider_id, str):
        raise GeminiMappingError("responseId must be a string")
    model = response.get("modelVersion", requested_model)
    if not isinstance(model, str):
        raise GeminiMappingError("modelVersion must be a string")

    return {
        "id": "chatcmpl_" + (provider_id or uuid.uuid4().hex),
        "object": "chat.completion",
        "model": model,
        "choices": [{
            "index": 0,
            "message": {"role": "assistant", "content": "".join(text_chunks)},
            "finish_reason": finish_reason,
        }],
        "usage": {
            "prompt_tokens": prompt_tokens,
            "completion_tokens": completion_tokens,
            "total_tokens": total_tokens,
        },
    }


def _nonnegative_int(value: Any, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise GeminiMappingError(f"{name} must be a non-negative integer")
    return value


@dataclass
class StreamingRetryBoundary:
    """Records the blueprint's no-retry-after-first-SSE-event rule.

    This helper only tracks protocol state. It does not retry requests, switch
    keys, or produce network/SSE output.
    """
    first_event_seen: bool = False

    def note_event(self) -> None:
        self.first_event_seen = True

    @property
    def retry_allowed(self) -> bool:
        return not self.first_event_seen

    @property
    def failure_disposition(self) -> str:
        return "retry_or_failover_may_be_considered" if self.retry_allowed else "terminate_stream_with_protocol_error"
