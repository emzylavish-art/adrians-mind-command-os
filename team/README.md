# Mind Command OS — Agent Team

The team manifest is the interoperability contract. The shared Python runner provides
a concrete JSON entrypoint for compatible hosts (Grok, Codex, Claude, or another
runner); it does not perform model inference or claim external services are live.

## Entry points

- `python team/runner.py` — JSON task through stdin.
- `python team/runner.py --task '{"operation":"list-tools"}'` — inspect tool catalog.
- `python team/runner.py --task '{"operation":"route","task":"inspect source","capabilities":["source_inventory"]}'` — create a specialist dispatch.
- `python team/runner.py --task '{"operation":"invoke","tool_id":"rea.scan","input":{"path":"."}}'` — execute the REA scanner.
- `python team/runner.py --task '{"operation":"invoke","tool_id":"security.scan","input":{"path":"."}}'` — run the offline defensive security scan.
- `python team/runner.py --task '{"operation":"invoke","tool_id":"team.health","input":{}}'` — inspect repository-declared readiness.
- `python team/runner.py --task '{"operation":"invoke","tool_id":"knowledge.search","input":{"path":"./notes","query":"agent tools"}}'` — search local knowledge files.
- `python team/runner.py --task '{"operation":"invoke","tool_id":"team.queue","input":{"operation":"enqueue","task":"inspect repo","payload":{"capabilities":["source_inventory"]}}}'` — persist a worker job.
- `python team/runner.py --task '{"operation":"invoke","tool_id":"team.orchestrator","input":{"action":"inventory"}}'` — check declared tools without calling a model.
- `python team/runner.py --task '{"operation":"invoke","tool_id":"team.manus","input":{"goal":"Write the local report.","transport":"local","state_dir":"team/state","project_id":"proof","tier":0}}'` — one local computer step. Cloud Manus is not called.
- `python team/runner.py --task '{"operation":"invoke","tool_id":"team.automations","input":{"state_dir":"team/state","db":"team/queue.sqlite3","trigger":{"type":"time","name":"daily-research-summary"}}}'` — enqueue into the existing queue. This does not start a scheduler.

The orchestration loop reuses `team/queue.py`, the approval tiers, and the Notion bus. It does not add a second queue. `team/state/KILL` stops the next gated action and survives a process restart. Tier 3+ requires an approval record. A fleet wake writes a record and does not spawn a specialist.


### JSON contract

Input requires an `operation`:
- `route`: requires `task`; optional `capabilities` and `context`.
- `list-tools`: returns declared catalog entries and their status.
- `invoke`: requires `tool_id`; optional `input` object.

Responses use `status`, `result`, `evidence`, `limitations`, and `dispatch`.
A declared catalog entry is not proof of an installed executable, configured provider,
credentials, or live runtime. Unsupported tools return a non-ready status rather than
being simulated. External actions and deployment remain gated by explicit authorization.

## Team map

- **Orchestrator** — task classification, planning, dispatch, synthesis.
- **Analysis / Research** — reasoning, requirements, evidence-based research; provider adapter required.
- **Engineering / Codex** — coding, refactoring, tests, CI.
- **REA** — offline source inventory and static reconnaissance.
- **Security** — defensive checks on owned or authorized systems.
- **God's Eyes / Arrow EA** — identity/source not verified; no fabricated implementation.
- **Knowledge** — retrieval/organization; knowledge-store adapter required.
- **Browser / Workflow** — browser tasks; authorized runtime and connector required.
- **QA / Release** — tests and validation; no automatic merge/deploy by default.
- **Observability** — status and logs.
- **Human Approval** — authorization gate for consequential external actions.

## Tests

`python -m unittest discover -s team -p 'test_*.py'`

The manifest remains the authority for capability matching, readiness, and requirements.


## MCP stdio server

A minimal JSON-RPC stdio server exposes tools marked `ready` in the manifest to MCP-compatible hosts:

```bash
python team/mcp_server.py
```

Configure an MCP client to launch that command from the repository root. The current
server publishes `rea.scan`, `security.scan`, `team.health`, `knowledge.search`, and `team.queue`, the currently implemented ready
tool adapters. The server implements `initialize`, `tools/list`, and `tools/call`;
it does not launch model agents or invent adapters for unresolved tools.


## Durable local task queue

`team/queue.py` provides a SQLite-backed queue with atomic worker claims, renewable
leases, bounded exponential retry backoff, attempt counts, and claim-token fencing.
It stores task payloads as data; it never executes them. Delivery remains at-least-once:
side-effecting tools must use idempotency keys or reconciliation because a crash can
occur after an external action but before completion is persisted.

```bash
python team/queue.py enqueue --task "inventory repository" --payload '{"path":"."}'
python team/queue.py claim --worker worker-1
python team/queue.py list
```

The shared runner and MCP server expose this as `team.queue` with actions
`enqueue`, `claim`, `renew`, `complete`, `fail`, `list`, `cancel`, `check`, `dead_letters`, and `replay`. For isolated tests, pass a
temporary `db` path. Do not put secrets into queued payloads. A worker must apply
authorization, tool policy, and any required human approval before external actions.


## Durable queue

See [QUEUE.md](QUEUE.md) for the SQLite queue CLI and lease semantics. The queue
persists tasks and worker claims, but it does not execute payloads. A worker process
must be separately launched and must validate queued instructions before dispatch.


## Specialist prompt resolution

The `team.agent.resolve` tool returns the checked-in specialist prompt and declared
requirements, either by explicit `agent_id` or by a task plus explicit capabilities.
It does not execute model inference. Compatible hosts such as Grok, Codex, or Claude
can use the returned prompt as their specialist instructions, then call the available
MCP tools. An unresolved specialist returns blocked rather than receiving fabricated
prompt content.


## Client setup and hosted transport

See [CLIENTS.md](CLIENTS.md) for MCP client configuration examples and the distinction
between stdio and hosted HTTP transports. See [REMOTE_MCP.md](REMOTE_MCP.md) for
container setup, authentication requirements, and hosting limitations.

Queue submissions can include a stable idempotency key to deduplicate client retries after uncertain responses. Replays with a different task or payload are rejected. This deduplicates enqueue records only; workers and external side effects remain at-least-once.


The `team.queue` runner and MCP adapter expose enqueue, claim, lease renewal, completion, failure, listing, durable cancellation, dead-letter listing, explicit replay, and trace-filtered event history. Enqueue accepts an optional `idempotency_key` for retry-safe queue-record creation.
