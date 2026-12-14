# Research implementation record — queue delivery and idempotency

Date: 2026-12-14  
Scope: local SQLite-backed agent job queue in `team/queue.py`.

## Findings grounded in primary sources

1. **At-least-once delivery requires idempotent consumers.** AWS documents that standard queue messages may be delivered more than once and recommends designing consumers so duplicate processing does not adversely affect state. This is the correct reliability model for a lease/retry worker; a successful enqueue or claim is not proof of exactly-once side effects.  
   Source: https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/standard-queues-at-least-once-delivery.html

2. **Uniqueness for optional keys can be enforced in SQLite without rebuilding legacy rows.** SQLite supports unique partial indexes, which constrain only rows matching the index predicate. The queue now uses a unique index over non-NULL idempotency keys, preserving existing jobs that have no key.  
   Source: https://www.sqlite.org/partialindex.html

3. **Deduplicating enqueue is not the same as exactly-once execution.** The queue-level key prevents duplicate job records when a caller retries an enqueue after an uncertain response. It cannot prevent a worker from repeating an external side effect after a crash between the side effect and durable completion. Downstream tools still need their own idempotency key, transactional outbox/inbox, or reconciliation strategy. This distinction follows the at-least-once behavior documented by AWS.

## Implemented in this branch

- Added nullable `jobs.idempotency_key` through an additive, repeatable schema migration.
- Added `idx_jobs_idempotency`, a unique partial index for non-NULL keys.
- Added optional CLI `enqueue --idempotency-key`.
- Identical task/payload replays return the existing job; reusing a key with a different task or payload is rejected.
- Key validation rejects empty, control-character, non-string, and over-255-character values.
- Added regression tests for duplicate replay, key-content conflicts, invalid keys, and legacy schema migration.
- Documented the at-least-once boundary; no exactly-once guarantee is claimed.

## Remaining reliability work — not marked complete

- Worker-side cancellation with durable cancellation intent and process termination.
- A distinct dead-letter operator workflow (terminal failed jobs are currently retained and queryable, not moved to a separate queue).
- Downstream idempotency/reconciliation for consequential side effects.
- Typed task/approval/evidence contracts, trace IDs, structured events, and enforceable delegation/concurrency budgets.
- Hosted worker and real-provider execution receipts.

## Verification rule

The branch's exact-head GitHub Actions results are the authority for build, typecheck, migration, unit, script, and browser verification. A local queue test does not prove a hosted worker, external provider, or production database is configured.

 
## Follow-up implementation — cancellation and dead-letter recovery

The queue now persists cancellation intent separately from the legacy job status constraint, avoiding a destructive table rebuild for existing databases. Claims exclude cancelled jobs; workers check cancellation before dispatch and during lease heartbeats; a cancelled worker terminates its child process; completion and failure updates are fenced against cancellation. Exhausted failures are recorded in a distinct `dead_letters` table and exposed through list/replay operations. Replay is explicit, resets attempts, and retains a replay receipt. This is not rollback: reconcile external side effects before replaying.

Automated regression coverage was added for queued/claimed cancellation, claim exclusion, completion fencing, dead-letter insertion, single replay, and worker termination on cancellation. Exact-head CI is required before these changes can be marked verified.

 
The worker also enforces a configurable hard execution deadline (default 900 seconds, bounded to 1–86,400 seconds). On expiry it terminates the runner child, waits briefly, then kills it if necessary. The shared runner passes the deadline explicitly and gives its own subprocess timeout a small supervisory margin.

 
## Traceability implementation

Every job now has a trace ID (caller-supplied or generated), including migrated legacy jobs. The queue appends structured lifecycle events for enqueue, claim, lease renewal, retry/dead-letter, completion, cancellation, and replay. Events can be queried by job ID or trace ID through the CLI, shared runner, and MCP adapter. Regression tests cover event order, event detail decoding, trace validation, and adapter exposure. Event records are diagnostic evidence, not proof of exactly-once downstream effects.
