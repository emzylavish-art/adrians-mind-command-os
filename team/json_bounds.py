"""Shared iterative JSON depth validation for untrusted and persisted payloads."""

MAX_JSON_DEPTH = 64


def validate_json_depth(value, label="JSON value"):
    """Reject excessive container nesting without recursing on attacker-controlled data."""
    stack = [(value, 0)]
    deepest_seen = {}
    while stack:
        current, depth = stack.pop()
        if depth > MAX_JSON_DEPTH:
            raise ValueError(f"{label} exceeded the {MAX_JSON_DEPTH}-level JSON depth limit")
        if isinstance(current, dict):
            identity = id(current)
            if deepest_seen.get(identity, -1) >= depth:
                continue
            deepest_seen[identity] = depth
            stack.extend((child, depth + 1) for child in current.values())
        elif isinstance(current, (list, tuple)):
            identity = id(current)
            if deepest_seen.get(identity, -1) >= depth:
                continue
            deepest_seen[identity] = depth
            stack.extend((child, depth + 1) for child in current)
