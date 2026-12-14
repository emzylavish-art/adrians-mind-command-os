# Research implementation record — queue delivery, cancellation, recovery, and traceability

Date: 2026-12-14  
Scope: local SQLite-backed agent job queue in `team/queue.py`, its worker, shared runner, and MCP adapter.

## Findings grounded in primary sources

1. **At-least-once delivery requires idempotent consumers.** AWS documents that standard queue messages may be delivered more than once and recommends designing consumers so duplicate processing does not adversely affect state. This is the correct reliability model for a lease/retry worker; a successful enqueue or claim is not proof of exactly-once side effects.  
   Source: https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/standard-queues-at-least-once-delivery.html

2. **Uniqueness for optional keys can be enforced in SQLite without rebuilding legacy rows.** SQLite supports unique partial indexes, which constrain only rows matching the index predicate. The queue uses a unique index over non-NULL idempotency keys, preserving existing jobs that have no key.  
   Source: https://www.sqlite.org/partialindex.html

3. **Deduplicating enqueue is not the same as exactly-once execution.** The queue-level key prevents duplicate job records when a caller retries an enqueue after an uncertain response. It cannot prevent a worker from repeating an external side effect after a crash between the side effect and durable completion. Downstream tools still need their own idempotency key, transactional outbox/inbox, or reconciliation strategy. This distinction follows the at-least-once behavior documented by AWS.

## Implemented in this branch

- Added nullable `jobs.idempotency_key` through an additive, repeatable schema migration and a unique partial index for non-NULL keys.
- Added optional CLI `enqueue --idempotency-key`; identical task/payload replays return the existing job, while key reuse with different content is rejected. Keys reject empty, control-character, non-string, and over-255-character values.
- Added durable cancellation intent without rebuilding the legacy job status constraint. Claims exclude cancelled jobs; workers check cancellation before dispatch and during lease heartbeats; a cancelled worker terminates its runner child; completion/failure updates are fenced against cancellation.
- Added a distinct `dead_letters` table and operator list/replay workflow. Exhausted failures and final expired leases are captured; replay is explicit, resets attempts, and retains replay history. External side effects must be reconciled before replay.
- Added a configurable hard execution deadline (default 900 seconds; accepted range 1–86,400) with graceful termination and forced-kill fallback.
- Added trace IDs (generated or caller-supplied) and append-only structured lifecycle events for enqueue, claim, lease renewal, retry/dead-letter, completion, cancellation, and replay. Events are queryable by job ID or trace ID through the CLI, runner, and MCP adapter.
- Updated `team/queue.py`, worker, runner, MCP adapter, manifest, documentation, and regression tests. Queue record deduplication is not represented as exactly-once downstream execution.

## Remaining work — explicitly not complete

- Typed task/agent/tool-call/approval/result/evidence contracts for the queue and enforceable per-agent budgets, concurrency, and delegation depth are not established by the queue implementation. The repository separately contains specialist prompt resolution (`team.agent.resolve`); that returns prompt text and requirements to a host and does not itself execute model inference or prove bounded autonomous delegation.
- Downstream idempotency/reconciliation for consequential side effects remains the responsibility of each integration.
- Hosted worker availability, real-provider connectivity, and production database/backup behavior require separate runtime receipts. A local SQLite worker and manifest declaration do not prove those services are running.
- Broader integration, monitoring, browser governance, memory, and native-device work remains tracked in `docs/IMPLEMENTATION_BACKLOG.md` and the project audit evidence. This queue research record does not claim the entire product backlog is complete.

## Verification record

For commit `fef2b351f3af7d228955c7a130e83c141b9b8ef6`, GitHub Actions production verification completed successfully: migration rehearsal, build, typecheck, four unit-test shards, script tests, interface inventory, dependency audit diagnostic, and lint report all passed. Agent Team/REA tests also passed. The browser workflow was cancelled for its WebKit, Chromium, and transition jobs; only browser zoom passed. Therefore browser verification is **incomplete**, not green. Re-run browser checks against the current exact head before release.

These CI results verify the listed repository checks only. They do not establish hosted-worker availability, external provider connectivity, production database configuration, or physical-device behavior.
