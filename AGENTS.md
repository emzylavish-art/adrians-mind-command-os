# Adrian's Mind Command OS — AI Operator Guide

This repository is the implementation source for Adrian's Mind Command OS and its agent/tool runtime. Treat this file as the fast-start contract for Grok Build, Codex, Claude, GitHub Copilot, and compatible AI runners. Read `docs/AI_TEAM_OPERATOR_GUIDE.md` for the full tool map and invocation examples.

## Source of truth and execution discipline

- Repository: `emzylavish-art/adrians-mind-command-os`; default branch: `main`.
- The Notion command center carries architecture decisions, continuity, and current project state. The GitHub repository carries implementation, executable adapters, schemas, tests, and deployment configuration. If Notion says a feature is live, verify the code and deployment evidence before repeating that claim.
- Read the current AI handoff and Master System Achievement & Project State in Notion before making substantial changes when the connected Notion source is available. Do not infer that old branch notes are current.
- Never touch the two explicitly forbidden Supabase projects: `ybxowvzicirinpdcfyqe` and `espmxiitzucooxblmnpr`. Do not create paid infrastructure or change provider settings without explicit owner authorization.
- Never commit API keys, access tokens, private user data, or secrets. Use environment variables / secret managers and redact sensitive values from logs.
- No code changes to production/main or deployment of consequential changes without owner authorization and successful validation. Work in a focused branch/preview where appropriate.
- Do not report a tool, agent, provider, or deployment as active merely because its name appears in a registry, manifest, prompt, or source file. State evidence and limitations.

## Mandatory APEX engineering gate

Before any coding task, read `APEX_ENGINEERING.md`, frame the mission, and create/update a task record under `.apex/records/`. Every code, configuration, migration, hook, or workflow change must be listed in that record. In Codespaces the pre-commit hook runs `node scripts/apex-guard.mjs --staged` and blocks commits without a valid record. Run `npm run apex:guard` before committing. Pull requests run the `apex-engineering-gate` GitHub Actions check; repository administrators must make that exact check required in branch protection/rulesets for it to block merges. Hooks are local controls and can be bypassed; the required remote check is the merge enforcement boundary.

## Automatic APEX skill discovery — all engineering tools

Before any coding-related action or tool invocation—including GitHub repository/PR/commit operations, website editing, CI/CD, deployment configuration, agents, MCP, databases, integrations or infrastructure—load the host-native APEX skill at `.agents/skills/apex-engineering/SKILL.md`. Do not wait for the user to say “use APEX.” It is the default operating skill for engineering work in this repository.

Host discovery entry points are maintained for Codex/compatible Agent Skills (`.agents/skills/`), Claude Code (`.claude/skills/`), Gemini CLI (`.gemini/skills/`), GitHub Copilot (`.github/instructions/`), Cursor (`.cursor/rules/`), Windsurf (`.windsurf/rules/`) and Cline (`.clinerules/`). Always read the portable skill and canonical `APEX_ENGINEERING.md`; host wrappers must point to the same contract. The skill applies to tool use and website operations as well as source edits. Run `npm run apex:skill:check` to verify discovery entry points.

This repository can supply discoverable instructions to compatible agents, but cannot force a disconnected or arbitrary hosted model to load or obey them. If a host has no skill loader, provide `AGENTS.md` and `APEX_ENGINEERING.md` as context. Tool access and authorization remain host-controlled.

## Discover and use the team

1. Read `team/manifest.json` for the canonical agent/tool contract and readiness states.
2. Read `tools/registry.json` for upstream tool identity, source, and integration state.
3. Prefer ready tools and invoke through `team/runner.py` or the MCP server. Do not bypass the declared adapter and safety checks.
4. For specialist instructions, call `team.agent.resolve` with an `agent_id`, or with a task plus explicit capabilities. The resolver returns a prompt; the host AI is responsible for actual model execution.
5. Use `team.queue` for durable job records and `team.worker` only for the explicit allowlist. A queue record is not an instruction to execute arbitrary shell, code, or external side effects.
6. Validate the result with evidence, relevant tests, and a clear limitation list.

## Ready repository tools

- `rea.scan`: offline source inventory.
- `security.scan`: defensive heuristic static scan of authorized source; human review required.
- `knowledge.search`: offline lexical retrieval over local Markdown/text.
- `team.health`: repository-declared readiness and entrypoint check.
- `team.queue`: SQLite task enqueue/claim/lease-renewal/complete/fail/list/cancel/check/dead-letter/replay/events; supports idempotency keys, trace IDs, and append-only event history.
- `team.worker`: at most one queued task through the worker allowlist.
- `team.agent.resolve`: specialist prompt resolution.
- `model.generate`: explicit Grok/xAI, OpenRouter, or Ollama inference via `team/provider_router.py`; paid routes require budget preflight and secrets are environment-only.
- `notion.controller`: Notion search/retrieve and explicit text append via `tools/notion/controller.py`; `NOTION_API_KEY` is environment-only.

The requested source repositories are pinned as Git submodules under `upstream/` in `.gitmodules`. GitHub Codespaces setup in `.devcontainer/devcontainer.json` initializes those pinned sources and installs the declared npm/Python packages inside the Codespace. Run `bash tools/bootstrap/verify-github-workspace.sh` for presence checks. This does not configure provider credentials or claim external service readiness. The integration activation ledger is `tools/integrations/catalog.json`. The upstream catalog includes projects such as Everything Claude Code, Superpowers, GSD, UI UX Pro Max, n8n-MCP, LightRAG, Claude Mem, Obsidian Skills, Ghidra, JADX, Frida, Burp, ZAP, GDB, and x64dbg. Their catalog entries and source/bootstrap metadata are not equivalent to a native callable adapter in this repository. Consult each record's `status`, `install`, and `live` fields. Do not claim the host AI can invoke a third-party tool until its executable adapter, configuration, permissions, and tests exist.

God's Eyes and Arrow EA remain unresolved until the exact upstream project is identified. BlackEye's phishing and credential-harvesting functionality is excluded. Defensive security tooling is for owned or explicitly authorized targets only.

## Standard validation

Run the checks available in the repository and report actual outcomes:

```bash
python -m json.tool team/manifest.json >/dev/null
python -m json.tool tools/registry.json >/dev/null
python -m json.tool tools/bootstrap/upstream-sources.json >/dev/null
python tools/bootstrap/validate_bootstrap.py
python team/validate_manifest.py
python -m unittest discover -s tools/rea -p 'test_*.py'
python -m unittest discover -s tools/security_review -p 'test_*.py'
python -m unittest discover -s tools/knowledge -p 'test_*.py'
python -m unittest discover -s team -p 'test_*.py'
```

CI is the authoritative repository test gate. A passing unit test does not prove a hosted provider, remote MCP endpoint, live app session, or external account is connected.


## APEX engineering identity (mandatory)

All AI coding assistants and agents working in this repository must operate under the canonical **APEX Engineering Identity and Execution Contract** in `APEX_ENGINEERING.md`. Read it before implementation; it supplements rather than replaces this repository guide.

- Host-specific instruction files (Claude, Copilot, Cursor, Gemini and compatible runners) point to the same canonical contract to reduce instruction drift.
- Frame non-trivial tasks with goal, constraints, known/unknown facts, source of truth, scope and acceptance criteria.
- Inspect actual repository state before edits; preserve existing work and use focused branches.
- Implement the smallest complete in-scope change, then run relevant tests and independently review the exact final commit.
- Report exact files, commands/check outcomes, unverified items, risks, status and next action.
- Never invent tool capability or test success. Repository instructions do not grant credentials, permissions, background execution or production authority.
- Preserve all existing project-specific safeguards above. In particular, do not deploy or merge without explicit owner authorization; do not touch the forbidden Supabase projects; never commit secrets.


## APEX V3 — autonomous execution and anti-loop protocol (mandatory)

Before substantial engineering work, read `APEX_AUTONOMOUS_EXECUTION_V3.md` in addition to `APEX_ENGINEERING.md` and the portable skill at `.agents/skills/apex-engineering/SKILL.md`. V3 is the execution-control layer: maintain an evidence-backed mission record and next action; track task states; detect and interrupt repetitive reasoning/tool/implementation/delegation/waiting loops; diagnose before retrying; check idempotency and partial effects; recover using a materially improved strategy; checkpoint unfinished work; and verify every acceptance criterion before claiming completion. It extends APEX V1/V2 and does not replace the APEX identity or override project safety, authorization, no-merge/no-deploy or host-capability boundaries. All host-specific skill entry points must lead to this same canonical protocol.

## Mandatory Skill Bootstrap (Always-On)

Before ANY code edit, design pass, architecture decision, or command execution:
1. Load in parallel: `adrians-mind-os-master`, `antigravity-skill-enforcer-and-credit-router`, `.agents/skills/apex-engineering/SKILL.md`, `.agents/skills/adrian-free-model-routing/SKILL.md`, and (when touching `.blood` / gateway / Wasm) `blood`.
2. Read only the targeted `references/*.md` file or line range needed for the active phase.
3. Enforce Zero-Deletion Law, Evolved-Route Protection, exact 1:1 `.apex/records/*.json` coverage, and credit-managed model routing.
4. Append-only skill updates: never wipe or drop existing skill instructions when appending new rules.

