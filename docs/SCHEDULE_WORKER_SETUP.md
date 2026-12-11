# Hosted schedule tick

## Current implementation

The existing shared-storage schedule pass is exposed at
`POST /api/mind/schedules/tick` for an explicitly authorized worker and at
`GET /api/mind/schedules/tick` for Vercel Cron.

The production Vercel configuration registers one daily invocation at
05:00 UTC. Vercel invokes cron routes only on production deployments. The
cron route requires a production environment variable named `CRON_SECRET`
with at least 32 characters; Vercel sends it as
`Authorization: Bearer <CRON_SECRET>`. Never put the value in Git, chat,
client code, or logs.

The manual POST route keeps its separate `MIND_SCHEDULE_WORKER_TOKEN`
environment variable. Both routes use constant-time token comparison and
return no-store responses.

## Execution boundary

This cron only calls `runLocalSchedulePass` with the hosted-worker policy.
That pass uses the shared transactional database, owner-scoped schedule
claims, lease checks, shared emergency-stop state, and the existing bounded
local schedule execution path.

It does **not**:
- call a model or spend provider credits;
- invoke arbitrary MCP or HTTP tools;
- perform unapproved external writes;
- start or provision Paperclip;
- create a persistent always-on Node.js worker.

External actions remain blocked behind their separate reviewed execution
and approval paths. This cron is a bounded schedule tick, not a replacement
for Paperclip or a general-purpose job queue.

## Activation and verification

1. Add `CRON_SECRET` in the existing Vercel project's Production environment.
   Use a random secret of at least 32 characters. Do not commit it.
2. Deploy the reviewed commit to the existing production project only after
   its CI and release checks pass.
3. Confirm the Cron entry appears in Vercel and that the protected GET returns
   a successful worker summary when invoked by Vercel.
4. Inspect the worker summary and durable run/schedule records. A 200 response
   alone is not evidence that any schedule was due or completed.
5. Check failure, skipped, recovered-lease, emergency-stop, and duplicate
   invocation behavior.

Cron delivery is a trigger, not a durable execution guarantee. The schedule
worker's own durable records and leases remain the source of truth. The
configured schedule is intentionally daily so the repository does not assume
a paid Vercel plan that permits more frequent cron expressions. Increase the
frequency only after the actual Vercel plan and deployment configuration are
verified.
