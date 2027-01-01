"""Provisional Nyx v1 boundary contracts for local validation only.

These contracts are not frozen with MindOS and do not implement an event bus,
identity system, durable memory, or an approval UI. Unknown fields fail closed.
"""
from __future__ import annotations

import re
from datetime import datetime
from typing import Any, Callable

CONTRACT_VERSION = "nyx.v1"
_ID = re.compile(r"^[A-Za-z0-9_.:-]{1,96}$")
_TRACE_ID = re.compile(r"^[0-9a-f]{32}$")
_SPAN_ID = re.compile(r"^[0-9a-f]{16}$")
_APP = re.compile(r"^[A-Za-z0-9_. -]{1,80}$")
TASK_STATES = {"queued", "accepted", "started", "checkpointed", "awaiting_approval", "completed", "failed", "cancelled"}
MODES = {"dry-run", "background", "drive", "guide"}
EVENT_DATA_KEYS = {"stage", "code", "approval_id", "checkpoint_ref"}


class ContractError(ValueError):
    """A contract payload is malformed or exceeds the declared boundary."""


def validate_task_submission(value: Any) -> dict[str, Any]:
    fields = {"contract_version", "tenant_id", "task_id", "request_id", "request_text", "mode", "allowed_apps", "created_at"}
    obj = _object(value, fields, "task submission")
    _version(obj)
    for key in ("tenant_id", "task_id", "request_id"):
        _identifier(obj[key], key)
    text = obj["request_text"]
    if not isinstance(text, str) or not text.strip() or len(text) > 12_000:
        raise ContractError("request_text must be non-empty text of at most 12000 characters")
    if not isinstance(obj["mode"], str) or obj["mode"] not in MODES:
        raise ContractError("mode is not a supported companion mode")
    apps = obj["allowed_apps"]
    if not isinstance(apps, list) or len(apps) > 32 or any(not isinstance(a, str) or not _APP.fullmatch(a) for a in apps):
        raise ContractError("allowed_apps must contain at most 32 short app identifiers")
    if len(set(apps)) != len(apps):
        raise ContractError("allowed_apps must not contain duplicates")
    _timestamp(obj["created_at"], "created_at")
    return obj


def validate_task_event(value: Any) -> dict[str, Any]:
    fields = {"contract_version", "event_id", "task_id", "sequence", "event_type", "occurred_at", "data"}
    obj = _object(value, fields, "task event")
    _version(obj)
    _identifier(obj["event_id"], "event_id")
    _identifier(obj["task_id"], "task_id")
    if isinstance(obj["sequence"], bool) or not isinstance(obj["sequence"], int) or obj["sequence"] < 1:
        raise ContractError("sequence must be a positive integer")
    if not isinstance(obj["event_type"], str) or obj["event_type"] not in TASK_STATES:
        raise ContractError("event_type is not a recognized task state")
    _timestamp(obj["occurred_at"], "occurred_at")
    data = obj["data"]
    if not isinstance(data, dict) or set(data) - EVENT_DATA_KEYS:
        raise ContractError("event data may contain only stage, code, approval_id, and checkpoint_ref")
    for key, item in data.items():
        if not isinstance(item, str) or not _ID.fullmatch(item):
            raise ContractError(f"event data {key} must be a short identifier")
    if obj["event_type"] == "awaiting_approval" and not _ID.fullmatch(data.get("approval_id", "")):
        raise ContractError("awaiting_approval events require an approval_id")
    return obj


def validate_approval_request(value: Any) -> dict[str, Any]:
    fields = {"contract_version", "approval_id", "task_id", "action_kind", "target_ref", "consequence", "evidence_refs", "requested_by", "expires_at"}
    obj = _object(value, fields, "approval request")
    _version(obj)
    for key in ("approval_id", "task_id", "target_ref", "requested_by"):
        _identifier(obj[key], key)
    if not isinstance(obj["action_kind"], str) or not _ID.fullmatch(obj["action_kind"]):
        raise ContractError("action_kind must be a short identifier")
    if not isinstance(obj["consequence"], str) or obj["consequence"] not in {"reversible", "external", "financial", "destructive"}:
        raise ContractError("consequence must be reversible, external, financial, or destructive")
    refs = obj["evidence_refs"]
    if not isinstance(refs, list) or not 1 <= len(refs) <= 16 or any(not isinstance(x, str) or not _ID.fullmatch(x) for x in refs):
        raise ContractError("evidence_refs must contain 1 to 16 evidence identifiers")
    _timestamp(obj["expires_at"], "expires_at")
    # This is a pending request, not an approval decision or execution grant.
    return obj


def validate_provenance_span(value: Any) -> dict[str, Any]:
    fields = {"contract_version", "trace_id", "span_id", "parent_span_id", "operation", "provider", "model", "started_at", "ended_at", "status", "input_tokens", "output_tokens"}
    obj = _object(value, fields, "provenance span")
    _version(obj)
    if not isinstance(obj["trace_id"], str) or not _TRACE_ID.fullmatch(obj["trace_id"]):
        raise ContractError("trace_id must be 32 lowercase hex characters")
    if not isinstance(obj["span_id"], str) or not _SPAN_ID.fullmatch(obj["span_id"]):
        raise ContractError("span_id must be 16 lowercase hex characters")
    parent = obj["parent_span_id"]
    if parent is not None and (not isinstance(parent, str) or not _SPAN_ID.fullmatch(parent)):
        raise ContractError("parent_span_id must be null or 16 lowercase hex characters")
    for key in ("operation", "provider", "model"):
        _identifier(obj[key], key)
    start = _timestamp(obj["started_at"], "started_at")
    end = _timestamp(obj["ended_at"], "ended_at")
    if end < start:
        raise ContractError("ended_at must not precede started_at")
    if not isinstance(obj["status"], str) or obj["status"] not in {"ok", "error", "cancelled"}:
        raise ContractError("status must be ok, error, or cancelled")
    for key in ("input_tokens", "output_tokens"):
        count = obj[key]
        if count is not None and (isinstance(count, bool) or not isinstance(count, int) or count < 0):
            raise ContractError(f"{key} must be null or a non-negative integer")
    # Content, credentials, user identifiers, and tool arguments are excluded by exact-field validation.
    return obj


def validate_memory_read_request(value: Any) -> dict[str, Any]:
    fields = {"contract_version", "tenant_id", "task_id", "categories"}
    obj = _object(value, fields, "memory read request")
    _version(obj)
    _identifier(obj["tenant_id"], "tenant_id")
    _identifier(obj["task_id"], "task_id")
    categories = obj["categories"]
    allowed = {"preferences", "task_facts", "provenance_refs"}
    if not isinstance(categories, list) or not categories or len(categories) > len(allowed) or any(not isinstance(x, str) or x not in allowed for x in categories):
        raise ContractError("categories must be a non-empty subset of the allowed memory categories")
    if len(set(categories)) != len(categories):
        raise ContractError("categories must not contain duplicates")
    return obj


def memory_write_granted(grant_ref: Any, verifier: Callable[[str], bool] | None) -> bool:
    """Require an external cryptographic grant verifier; absent/invalid means deny.

    The verifier must validate issuer authority and bind the grant to the write
    transaction. This module has no keys, grant format, or durable-write path.
    """
    if not isinstance(grant_ref, str) or not _ID.fullmatch(grant_ref) or not callable(verifier):
        return False
    try:
        return verifier(grant_ref) is True
    except Exception:
        return False


def _object(value: Any, fields: set[str], label: str) -> dict[str, Any]:
    if not isinstance(value, dict) or set(value) != fields:
        raise ContractError(f"{label} must contain exactly: {', '.join(sorted(fields))}")
    return value


def _version(value: dict[str, Any]) -> None:
    if value["contract_version"] != CONTRACT_VERSION:
        raise ContractError(f"contract_version must be {CONTRACT_VERSION}")


def _identifier(value: Any, name: str) -> None:
    if not isinstance(value, str) or not _ID.fullmatch(value):
        raise ContractError(f"{name} must be a short identifier")


def _timestamp(value: Any, name: str) -> datetime:
    if not isinstance(value, str):
        raise ContractError(f"{name} must be an ISO-8601 timestamp with timezone")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ContractError(f"{name} must be an ISO-8601 timestamp with timezone") from exc
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise ContractError(f"{name} must include a timezone")
    return parsed
