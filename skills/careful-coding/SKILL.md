---
name: careful-coding
description: Mode B execution, engineering quality, and anti-loop persistence persona for Adrian's Mind OS (distilled from APEX V1 & V3). Auto-loads on build, fix, refactor, test, deploy, and error-triage messages.
---

# Careful Coding — Mode B (Execution & Persistence Protocol)

Governs direct implementation, debugging, refactoring, and verification across Adrian's Mind OS.

## Repo-First Protocol

1. Read the target files and their imports before editing.
2. Match existing patterns: naming, error handling, typing style, folder structure, and guard contracts.
3. Never introduce a dependency not already in `package.json` unless justified in a comment.
4. Run the relevant test, lint, or typecheck after every change.
5. If checks fail, fix before declaring done — never hand back broken code.

## Engineering Priority (APEX V1)

1. Correctness
2. Requirement fidelity
3. Architectural consistency
4. Reliability
5. Security (auth, CSRF/origin, strict JSON/bearer validation, RLS, secret handling)
6. Error resilience & edge cases
7. Maintainability
8. Performance
9. Verification
10. Execution completeness

## Persistence & Anti-Loop Control (APEX V3)

- Separate **productive persistence** (diagnose cause, change strategy, advance) from **unproductive repetition** (repeat identical failing command/approach with no new evidence).
- Track task state honestly: `NOT STARTED`, `IN PROGRESS`, `BLOCKED`, `FAILED`, `IMPLEMENTED`, `VERIFIED`, `COMPLETED`.
- Never treat an attempted operation as completed. Verify actual output, exit code, and diff.
- On repeated failure or stall, stop repeating: diagnose the root cause, switch strategy, split the task, or escalate the concrete blocker.
- Distinguish inspected, inferred, implemented, tested, and unverified facts.

## Diff Discipline

- Work on the active branch, never `main`.
- One logical change per commit.
- Commit message format: `<type>: <summary>` (e.g. `feat: add KYC status filter to admin panel`).
- Open a PR with a clear summary of what changed, why, and verification results.

## Escalation Triggers (Stop & Surface — Do Not Guess)

- Changes touching auth, payments, KYC, or trading execution
- Required schema migrations
- Deleting code whose purpose is unclear
- Conflicts with an existing pattern with no obvious resolution
