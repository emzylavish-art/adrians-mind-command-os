# Persistent agent worker

## What this worker does

This is a separate, long-lived worker process for tasks explicitly queued with `enqueuePersistentRun`. It uses the existing shared workspace snapshot, run leases, owner stop state, approval receipts and worker-heartbeat table.

- Continues opted-in runs after a chat tab is closed or refreshed, as long as this worker and shared database remain available.
- Advances permitted local workspace steps and checkpoints the run after each pass.
- Runs a model step only when the owner has granted the exact, current one-use approval for that step. Background model dispatch is **free-only**; paid model calls are disabled.
- Pauses at the configured owner check-in time, duration deadline or model-call limit.
- Respects the shared emergency stop and writes shared-database worker heartbeat/health data.

## Explicit limitations

- Browser, Gmail and other external side-effecting tools are not dispatched by this worker. They remain in the run for owner review and an appropriate authorized runtime.
- Persistent mode currently rejects delegation plans.
- Model calls require an exact owner approval for each model step. The worker does not invent or broaden approval.
- Paid model execution, per-task monetary spend ceilings beyond the existing owner financial policy, self-critique loops and multiday replay are not enabled by this worker.
- A script being present in GitHub does not mean a worker is running. A hosted process must be provisioned and its heartbeat verified separately.

## Runtime-readiness evidence

The Scheduled panel reports a source-specific worker heartbeat, not a general integration-ready state:

- A fresh local status file identifies the local schedule-worker process.
- A fresh shared-database row identifies the persistent-agent worker process.
- A missing, stopped, invalid, or stale heartbeat means runtime readiness is not established.
- While the Scheduled panel is open and visible, the UI rechecks worker health every 30 seconds and on focus/visibility restoration. Hidden tabs do not poll; browser suspension can delay a timer.

Configuration readiness and provider/service connectivity are reported as **not checked** by this probe. A shared-database heartbeat does not establish the process's physical hosting location, prove that a provider is reachable, or verify that a task succeeded. The worker runtime and provider connections must be verified independently. Periodic browser checks improve freshness of the displayed snapshot but do not guarantee continuous monitoring.

## Host requirements

1. Provision a private, continuously running Node.js host with outbound access to the configured shared Neon/Postgres database.
2. Configure the same shared database environment used by the app. The worker refuses to start unless the database adapter reports `neon`; local PGlite is rejected.
3. Apply the repository migrations before starting the worker, including the existing `mind_worker_heartbeat` migration.
4. Set a stable unique `MIND_PERSISTENT_WORKER_ID` and optionally `MIND_PERSISTENT_WORKER_INTERVAL_MS` (5,000-60,000 ms; default 15,000).
5. Start with `npm run worker:persistent`. Stop with SIGTERM or SIGINT; the process finishes the current pass and writes a stopped heartbeat.

Do not expose this worker as a public unauthenticated HTTP endpoint. It connects directly to the shared database and uses the server-side provider/approval controls. Do not put provider secrets in the repository.

## Run policy

Persistent runs are opt-in and have a 1/2/4/8-hour deadline, a 15/30/60-minute owner check-in, a 1-8 model-call limit and a free-only model policy. Resume after a check-in only after reviewing the run. The deadline and model-call limit are not silently extended by resume.

## Not yet done

This code change does not provision a VPS, configure database credentials, start the worker, or prove a live hosted heartbeat. Those are owner-controlled infrastructure actions and must be verified on the chosen host.
