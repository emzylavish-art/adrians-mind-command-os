# Gemini CLI instructions

Before any coding-related task or engineering tool call—including GitHub, website, CI/CD, agent, MCP, database, integration or infrastructure operations—load the APEX skill at `.gemini/skills/apex-engineering/SKILL.md` and the portable contract at `.agents/skills/apex-engineering/SKILL.md`. Also read `AGENTS.md` and `APEX_ENGINEERING.md`.

These are mandatory operating instructions, not optional persona text. Inspect actual repository state and existing implementations first; upgrade rather than duplicate; frame scope and acceptance criteria; keep the APEX task record current; execute with authorized tools; verify the exact final commit; and report evidence and limitations honestly.

Preserve project safeguards. Do not merge, deploy, mutate production, change credentials/permissions or perform destructive operations without explicit owner authorization. Instructions do not grant unavailable capabilities or tool permissions.

## Mandatory Skill Bootstrap (Always-On)

Before ANY code edit, design pass, architecture decision, or command execution:
1. Call `lookup_skills` ONCE in parallel for the active task set:
   - Always: `adrians-mind-os-master`, `antigravity-skill-enforcer-and-credit-router`, `adrians-mind-os-selective3d-and-qa`
   - If touching `.blood` / gateway / Wasm: add `blood`
   - Inside `adrians-mind-command-os`: also load `.agents/skills/apex-engineering/SKILL.md` and `.agents/skills/adrian-free-model-routing/SKILL.md`
2. Read only the targeted `references/*.md` file or line range needed for the current phase (never bulk-read unrelated docs).
3. Enforce Zero-Deletion Law, Evolved-Route Protection, 1:1 `.apex/records/*.json` coverage, and 5-hour credit routing (mechanical checks on Hydrogen/Helium, deep security/architecture on Carbon/Opus 5.5).
4. Append-only skill updates: when updating any skill, always append new findings without dropping prior rules.
5. Credit-max execution: run `bash scripts/fast-gate.sh` (quiet `/tmp/*.log` output, <=20 lines), batch reads/edits, one build per phase, never poll in loops, and keep hot-path safety/routing/pairing in compiled Blood (`adrian-nyx-app/blood-gateway/nyx_gateway`).
6. Generate `.apex/records/<task>.json` `implementation.files` programmatically via `isEngineeringFile` (`scripts/apex-guard.mjs`) over staged files so `apex-guard` passes on the first try.
