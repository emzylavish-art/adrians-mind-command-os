# Durable Worker Queue

SQLite-backed persistent task queue for local Mind Command OS worker processes.

## CLI

```bash
python team/queue.py enqueue --task "inspect repository" --payload '{"capabilities":["source_inventory"]}'
python team/queue.py claim --worker worker-01 --lease-seconds 120
python team/queue.py list --status queued
python team/queue.py renew --id JOB_ID --worker worker-01 --claim-token CLAIM_TOKEN --lease-seconds 120
python team/queue.py complete --id JOB_ID --worker worker-01 --claim-token CLAIM_TOKEN --result '{"status":"done"}'
python team/queue.py fail --id JOB_ID --worker worker-01 --error "temporary failure"
```

The queue persists job state, tracks attempts, and supports lease expiry/reclaim.
Failed jobs use bounded exponential retry backoff (2 seconds, 4 seconds, 8 seconds,
then capped at 300 seconds); ready new work is not blocked behind delayed retries.
The worker renews active leases using the exact claim token and stops its runner child
if ownership is lost. A job's payload is data only: the queue never executes it. Worker
code must validate the payload, select permitted tools, and honor approval requirements.
Completion, renewal, and failure require the worker ID and claim token currently holding
the claim.

The default database is `team/queue.sqlite3` and is ignored by Git. Use `--db` to
select another local database. This provides durable local queue state, not a hosted
multi-machine worker service or a guarantee that any worker is running. Delivery is at-least-once: a process or machine can fail after an external side effect but before recording completion. Tools that perform writes, payments, messages, or other consequential actions must use an idempotency key (preferably the job ID) or an external reconciliation/outbox pattern; lease renewal is not an exactly-once guarantee.


## Allowlisted worker

Run one queued tool job:

```bash
python team/worker.py --worker-id worker-01 --once
```

Run a polling worker (stops after 20 completed/failed jobs):

```bash
python team/worker.py --worker-id worker-01 --max-jobs 20
```

Payloads must name an allowlisted tool such as `team.health`, `rea.scan`,
`security.scan`, `knowledge.search`, `team.manus`, `team.orchestrator`,
`team.automations`, or `team.fleet`. The worker rejects arbitrary tool IDs
and never executes shell/code from job data. A polling worker is an explicitly
launched process; it is not automatically hosted as an OS service.

## Idempotent enqueue

Call `enqueue` with a caller-generated stable `--idempotency-key` when retrying the same submission after an uncertain response. The queue returns the original job for an identical task and JSON payload; reusing the key with a different task or payload is rejected. Keys are unique across the queue and limited to 255 printable characters. A missing key retains the legacy at-least-once enqueue behavior. This prevents duplicate queue rows; it does not make downstream side effects exactly-once. Tools still need their own idempotency keys or reconciliation.


The shared runner and MCP `team.queue` adapter expose `enqueue`, `claim`, `renew`, `complete`, `fail`, `list`, `cancel`, `check`, `dead_letters`, and `replay`. The enqueue adapter accepts the optional `idempotency_key` field supported by the CLI.

 
## Trace IDs and event history

Each enqueue receives a generated trace ID unless the caller supplies a stable one. The queue appends structured events for enqueue, claim, lease renewal, retry/dead-letter, completion, cancellation, and replay. Inspect them with `python team/queue.py events --job-id JOB_ID` or `--trace-id TRACE_ID`. Event history is append-only and supports diagnosis; it does not establish exactly-once external side effects.

## Durable cancellation and dead letters

Cancel queued or running work with `python team/queue.py cancel --id JOB_ID --reason "operator stop"`. Cancellation intent is persisted and excluded from future claims; a running worker checks it at startup and each lease heartbeat, then terminates its runner child. Completion/failure is fenced against a cancelled job. Inspect exhausted jobs with `python team/queue.py dead-letters`; replay one explicitly with `python team/queue.py replay --id JOB_ID`. Replay resets the attempt counter and is recorded in dead-letter history. Cancellation cannot undo an external side effect that already happened; reconcile such effects before replaying.

 
Worker task execution is bounded by `--task-timeout-seconds` (default 900; allowed 1–86400). A timed-out runner receives termination, followed by forced kill if it does not exit within the grace period. This is separate from the renewable queue lease.
