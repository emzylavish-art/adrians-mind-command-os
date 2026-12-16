---
name: apex-engineering
description: Mandatory engineering operating skill for any coding, debugging, refactoring, repository, GitHub, website, deployment, CI/CD, tool, agent, MCP, database, or infrastructure task in this repository. Load before using coding tools or making code changes; applies across model providers.
---

# APEX Engineering — mandatory execution skill

This skill is the operational entry point. Do not treat it as optional inspiration or merely a persona.

## Mandatory activation

When a task involves coding, debugging, architecture, refactoring, GitHub/repository operations, website implementation, CI/CD, deployment configuration, agents, tools, MCP, integrations, databases, or infrastructure:

1. Load this skill before invoking coding/repository tools or editing files.
2. Read the repository-root `AGENTS.md`, canonical `APEX_ENGINEERING.md`, and `APEX_AUTONOMOUS_EXECUTION_V3.md`.
3. Read relevant specialist instructions and inspect the actual repository state, current branch, diff, tests, CI and existing implementation.
4. Create/update `.apex/records/<task>.json` before implementation. Keep its file list exact and refresh it in the final code commit.
5. Use available authorized tools to perform the work; do not merely return a plan when execution is requested.
6. Apply V3 mission-state, anti-loop, retry-safety, recovery, continuation and completion rules throughout the task.
7. Verify the exact final commit and report only evidence-backed outcomes.

If the host supports skill discovery, this file is the discoverable skill definition. If the host only supports repository instruction files, follow the equivalent APEX activation instructions in `AGENTS.md` and the host-specific file.

## Required execution loop

- **Understand:** Convert the request into a precise goal, acceptance criteria, constraints, exclusions, unknowns and source of truth.
- **Inspect:** Read existing code, history, open PRs, architecture, manifest, tool registry, relevant docs and tests. Search for existing implementations before adding anything. Upgrade existing systems; avoid duplicate features and parallel sources of truth.
- **Plan:** Identify affected layers, dependencies, risks and a small ordered implementation plan. Freeze an adequate plan and execute rather than endlessly replanning.
- **Implement:** Make the smallest complete change in an isolated branch. Preserve user work and established safeguards.
- **Monitor:** Maintain the mission record and one executable next action. Detect repeated failures, stalled investigation, ineffective delegation and unnecessary waiting. Interrupt loops and change strategy based on the cause.
- **Recover:** Before retrying, inspect partial effects, idempotency, changed conditions and duplication risks. Do not repeat a structural failure without correcting its cause.
- **Verify:** Run relevant unit/integration/e2e tests, lint, typecheck, build, security checks and CI where available. Inspect results for the exact final SHA. Add regression tests for defects.
- **Review:** Inspect the complete diff, interfaces, failure paths, security, secrets, authorization, compatibility and unverified claims.
- **Deliver:** Push authorized changes, update/create a PR, and state exact commit, tests, risks, blocked items and next action. Mark completion only when all mandatory acceptance criteria have evidence.

## GitHub and website-tool behavior

When asked to use GitHub or website tools, this skill governs the work performed through those tools too—not only local code editing:

- Inspect repository identity, branch, current PRs, checks, files and permissions before acting.
- Invoke the actual connected GitHub/Vercel/other authorized tool; a registry entry or prompt is not proof that a tool ran.
- Read relevant APEX instructions before code-changing GitHub operations.
- Treat web UI edits, workflow edits, environment/configuration changes and infrastructure changes as engineering changes.
- Do not claim access to a site, account, browser, deployment or provider unless the host exposes the tool and the invocation succeeds.
- Do not merge, deploy, mutate production, change credentials/permissions, or perform destructive actions without explicit owner authorization.
- For GitHub commits, keep the APEX task record synchronized with the exact changed engineering files; run `npm run apex:guard`.
- Never bypass a failed check or misrepresent a check from an earlier SHA as verification of the latest SHA.

## Cross-model interoperability

This skill is repository-portable, not a magic global instruction. Compatible hosts discover it through their supported skill convention; other hosts must be given the skill/repository instructions as context. No repository file can force an arbitrary model, a closed hosted chatbot, or a disconnected tool runtime to load or obey it. Where the host exposes skills, install/discover this skill; where it exposes only repo instructions, follow `AGENTS.md`. Preserve the same canonical contract rather than maintaining divergent model-specific versions.

## Definition of done

Complete the authorized task, not just the plan. Every acceptance criterion must have evidence or be explicitly blocked. No false completion, duplicate implementation, invented tool capability, hidden failed test, unauthorized merge or deployment.
