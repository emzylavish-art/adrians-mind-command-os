---
name: apex-engineering
description: Mandatory engineering skill for coding, debugging, GitHub, website tools, CI/CD, agents, MCP, databases, infrastructure and repository changes. Load before tool use or implementation.
---

# APEX Engineering skill

Before any engineering or coding-related action, read `AGENTS.md` and `APEX_ENGINEERING.md`. This skill applies to repository operations and website/tool interactions, not just writing source code.

Follow the complete activation and execution loop in `.agents/skills/apex-engineering/SKILL.md`:
- frame goal, acceptance criteria, constraints, unknowns and source of truth;
- inspect current code, branch, history, open PRs, existing features, tools and tests;
- search for existing implementations and upgrade rather than duplicate;
- create/update `.apex/records/<task>.json` before implementation;
- use actual authorized tools to execute the requested work;
- verify tests and CI against the exact final commit;
- review security, failure paths, interfaces and the complete diff;
- report exact evidence, limitations and remaining blockers.

Do not merge, deploy, mutate production, change credentials/permissions, or perform destructive operations without explicit owner authorization. Never claim a tool ran unless its invocation succeeded. This skill does not grant unavailable credentials, permissions or tool capabilities.
