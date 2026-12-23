# Mind Command OS — Implementation Backlog

This backlog converts the intended system into verifiable engineering work. It is not a claim that these features are complete. Update each item with a commit, test result, or live verification record when finished.

## P0 — Establish trustworthy baseline

- [x] Inventory routes, packages, database migrations, agent code, scripts, deployment configuration, and tests — see [Repository Baseline Inventory](REPOSITORY_BASELINE_INVENTORY_2026-12-16.md), captured at commit `77cc454c22a1ef060e7334f4cf8328f8a856f1ad`.
- [x] Run build, typecheck, lint, and test commands; capture exact commands, exit codes, and known failures — see [Repository Baseline Validation](BASELINE_VALIDATION_2026-12-16.md). At the baseline snapshot, build/lint passed with warnings, full typecheck did not complete, and the Node 22 suite had one stale dashboard-source assertion. The separate [route-test follow-up](../.apex/records/2026-12-16-dashboard-public-route-test.json) corrected the test-only assertion; the full Node 22 suite then passed with 3,875 passed, 0 failed and 6 skipped. Full-project typecheck remains unresolved.
- [x] Reconcile conflicting docs and mark stale claims with corrections — see [Repository Documentation Reconciliation](DOCS_RECONCILIATION_2026-12-16.md) for the historical/current status distinction, evidence and task-record close-outs.
- [x] Review environment examples and tracked files for secrets; verify ignore rules cover local credentials/runtime artifacts — see [Tracked Secrets and Ignore Rules Review](SECRET_IGNORE_REVIEW_2026-12-16.md). All `.env.example` assignments are empty; provider-shaped matches were confined to test fixtures and no live credential was confirmed in the current tracked tree. The ignore matrix preserves `.env.example` and checks that no tracked file is hidden. The report records the 24 unscanned submodule gitlinks and excludes Git history/external secret stores.
- [x] Audit the Windows installer ordering and configuration generation; test install/uninstall/stop paths in a disposable Windows environment — [audit, fake-dashboard harness, and native validation gate](WINDOWS_INSTALLER_AUDIT_2026-12-16.md). A loopback-only fake dashboard, injected handshake/revocation failures, PowerShell smoke harness, and `windows-latest` NSIS workflow are checked in. Run `50595071300` passed steps 1–7 and progressed through silent NSIS install, cleanup-failure uninstall, successful uninstall and local stop, confirming the `/SD IDOK` correction moved past the previous hang. It then failed at existing-config re-pair with Windows PowerShell 5.1 `File.Replace` error `The path is not of a legal form`: `$null` was coerced to an empty backup path. Both config commit and rollback restore now pass `[System.Management.Automation.Language.NullString]::Value`; the generated map is refreshed, focused tests pass 25/25, and the staged APEX gate passes for exactly three engineering files. The smoke harness has a hard 120-second process wait/tree kill; production `nsExec /TIMEOUT=120000` remains inactivity-based and resets on stdout. Native run `50595517493` completed successfully across steps 1–8 with no annotations. Its smoke assertions passed NSIS install and both uninstall outcomes, successful re-pair, rollback/state restoration, revoke-failure, invalid-manifest, and rejected/lost/incomplete-handshake cases. Review found its stop case only checked marker creation without a matching worker, so a new smoke assertion now launches an inert same-user fixture worker and requires the actual stop helper to terminate it. Run `50596095719` failed before smoke because the worker-order contract assumed LF newlines; a CRLF simulation reproduced it and the assertion was normalized. Corrected run `50596273402` for `d76dd699` passed all eight steps, including the actual process-tree stop assertion, with no annotations. The defined P0 lifecycle audit is complete; the documented `nsExec` inactivity-timeout caveat remains a follow-up risk, not a failed test.
- [x] Create a capability matrix with evidence and owner for every integration — see [Integration Capability Matrix](INTEGRATIONS.md) for the 39-entry catalog union, first-party adapters, functional owners, evidence and live-connectivity limits.

## P1 — Reliable agent execution core

- [x] Define typed task, agent, tool-call, approval, result, and evidence schemas — [runtime contracts, enforced Fleet boundaries, limits, and open trust boundaries](AGENT_EXECUTION_CONTRACTS.md); focused contract tests pass.
- [x] Implement durable job storage and a worker that polls/claims jobs with leases — the local SQLite queue, claim-token-fenced leases, and explicitly launched polling worker are implemented ([queue contract](../team/QUEUE.md), [queue](../team/queue.py), [worker](../team/worker.py)). This is repository implementation evidence only; it does not establish that a hosted worker is provisioned or running.
- [x] Add bounded retry/backoff, enqueue idempotency keys, and expired-lease restart recovery.
- [x] Add a configurable hard task deadline with graceful termination and forced kill fallback.
- [x] Add task trace IDs and append-only structured job event logs.
- [ ] Complete agent registry policy: explicit permission tiers, aggregate/rolling model-call and token/monetary budgets, and a general delegation-policy model remain open. Partial progress: the local Fleet registry exposes `maxDelegatedChildren` (1–2, default 2) and `maxModelCalls` per run (0–8, default 8), pins both to new runs, and enforces them without changing tool/scope ceilings or the one-level hard limit. Zero model calls disables model steps. Durable model calls share the owner provider-dispatch reservation/settlement path; an owner-only exact-operation reconciliation distinguishes verified not-sent (release slot, fresh approval required) from confirmed sent with no reply (consume slot, close run) without retrying or clearing a financial hold. These per-run ceilings are not an across-run spend budget or complete permission policy; agent role/prompt-version/tool allowlist, step budget, `maxConcurrentRuns`, and these bounded controls do not close the broader policy work.
- [x] Enforce delegation depth and per-agent concurrency in code, not only prompts — depth is bounded by the task schema and executor; `maxConcurrentRuns` (1–4) is checked before local steps, with earlier same-tick admissions included, and before durable external/model claims. Live leases and unresolved claims/outcomes count once per run; unresolved outcomes block alternate local/external/model claims. Durable claims serialize in owner transactions; browser snapshots are not distributed locks.
- [ ] Implement specialist dispatch and result validation; reject malformed or unsupported claims.
  - Partial progress: Fleet now binds persisted step receipts to their run/plan/tool and requires complete plan-bound child evidence before delegated aggregation. This does not authenticate the producer or validate semantic truth; specialist-selection policy and factual result validation remain open. See [Agent Execution Contracts](AGENT_EXECUTION_CONTRACTS.md).
- [ ] Expose runtime readiness separately from configuration readiness and service connectivity — the worker-health slice now reports local schedule-worker or shared persistent-agent heartbeat liveness, with configuration and provider connectivity marked not checked. This does not establish physical hosting or complete the broader readiness contract; see [Persistent Agent Worker](PERSISTENT_AGENT_WORKER.md).

## P2 — Real integration adapters

- [ ] For each provider, define required credentials, scopes, health check, supported operations, and failure states.
- [ ] Implement actual adapter calls and contract tests; do not treat stubs as connected.
- [ ] Add OAuth state/PKCE and secure token storage where applicable.
- [ ] Add connection checks that do not reveal secrets.
- [ ] Add tool/skill manifest with version, source, license, compatibility, permissions, install instructions, and test status.
- [ ] Make tool installation explicit, reversible, and auditable.

## P3 — Monitoring and recovery

- [ ] Add configured target registry for websites/services, schedule, expected response, and safe check policy.
- [ ] Run health checks through a durable scheduler and record uptime, latency, errors, and evidence.
- [ ] Detect expired sessions/login challenges; alert and pause protected workflows rather than bypassing them.
- [ ] Add incident lifecycle: detected, triaged, action proposed, approval requested, resolved, verified.
- [ ] Implement bounded, reversible recovery actions with dry-run and approval policy.
- [ ] Add alert delivery configuration and test notifications.

## P4 — Browser and action governance

- [ ] Separate observe/read from write/submit/publish/delete operations.
- [ ] Require explicit approval for consequential external actions.
- [ ] Record target, action, rationale, approval identity, timestamp, and outcome.
- [ ] Support screenshot/DOM evidence where permitted and redact sensitive values.
- [ ] Provide stop button, global kill switch, and per-agent cancellation.
- [ ] Verify policy enforcement in automated tests.

## P5 — Memory, knowledge, and self-improvement

- [ ] Implement source-linked memory with provenance, timestamps, confidence, and conflict resolution.
- [ ] Add retention/deletion controls; avoid storing all conversation text by default.
- [ ] Evaluate retrieval quality with a repeatable test set.
- [ ] Add failure-to-test-to-issue workflow; include reproduction and redacted logs.
- [ ] Allow agents to propose code changes in branches/PRs; require configured review before merge/deploy.
- [ ] Add release notes and rollback instructions.

## Definition of done

A capability is done only when implementation is present, a relevant automated test passes, configuration/permissions and failure modes are documented, and its status is supported by evidence. Live claims require a timestamped real-service verification record.

## Guardrails retained

- Do not touch Oak Bridge Capital or BridgePoint.
- Do not use the protected Supabase project IDs previously excluded by the owner.
- Do not add a paid database/service without explicit approval.
- Do not expose or commit secrets.
- Do not delete database tests or weaken tests merely to obtain a green result.
- Do not claim hosted workers, provider connections, or local installation unless verified.

### P1 queue reliability — implemented in this branch

- [x] Durable SQLite job storage, worker polling/claiming, renewable fenced leases, bounded retry/backoff, and restart recovery through expired-lease reclamation.
- [x] Idempotent enqueue retries: a unique optional key returns the original job for the same task/payload and rejects key reuse with different content; additive migration preserves existing rows.
- [x] Durable cancellation intent, worker heartbeat checks, child-process termination, cancellation fencing, hard task deadlines, and forced-kill fallback are implemented. Exhausted failures enter a separate dead-letter table; operators can list and explicitly replay them. External side effects still require reconciliation before replay.
- [x] Typed task, agent, tool-call, approval, result, and evidence contracts are enforced at Fleet enqueue/persistence boundaries and covered by tests — see [Agent Execution Contracts](AGENT_EXECUTION_CONTRACTS.md).
- [x] Per-agent active-run cap is configurable from 1–4 and enforced before local work and durable external/model claims; live leases and unresolved claims/outcomes count once per run, and unknown outcomes block alternate claim paths. Delegated task depth remains capped at one child level. See [Agent Execution Contracts](AGENT_EXECUTION_CONTRACTS.md) for occupancy semantics and browser-snapshot limitations.
- [ ] Broader per-agent permission tiers, aggregate/rolling model-call and token/monetary budgets, and delegation policy beyond the implemented `maxDelegatedChildren` (1–2 per delegation) and `maxModelCalls` (0–8 per run) limits remain open. Queue trace IDs and structured lifecycle events are implemented.

These checkboxes describe repository implementation only. Hosted worker availability and live provider connectivity require separate runtime receipts.
