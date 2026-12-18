#!/usr/bin/env python3
"""Record coding-process hook events without storing prompts or secrets."""

import json
import os
import sys
from pathlib import Path


def main() -> int:
    raw = sys.stdin.read(65_536)
    try:
        payload = json.loads(raw) if raw.strip() else {}
    except json.JSONDecodeError:
        payload = {}
    if not isinstance(payload, dict):
        payload = {}
    event = payload.get("hook_event_name")
    tool = payload.get("tool_name")
    agent = payload.get("agent_name")
    line = json.dumps(
        {
            "event": event[:120] if isinstance(event, str) else "unknown",
            "tool": tool[:120] if isinstance(tool, str) else "",
            "agent": agent[:120] if isinstance(agent, str) else "",
        },
        separators=(",", ":"),
    )
    default_home = Path(os.environ.get("KIMI_CODE_HOME") or (Path.home() / ".local" / "share" / "adrian-build-home"))
    destination = Path(sys.argv[1]) if len(sys.argv) > 1 else default_home / "proof" / "hooks.jsonl"
    if destination.is_symlink():
        return 1
    destination.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_APPEND | getattr(os, "O_NOFOLLOW", 0), 0o600)
    with os.fdopen(fd, "a", encoding="utf-8") as handle:
        handle.write(line + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
