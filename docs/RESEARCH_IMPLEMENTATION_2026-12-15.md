# Research implementation — 2026-12-15: bounded MCP and queue payloads

## Scope

This follow-on extends the consolidated remote-MCP approval and durable-worker branch. It does not enable endpoints, configure credentials, invoke providers, migrate a live database, merge, or deploy.

## New guardrails

- Remote MCP request bodies are capped at 1 MB before network dispatch.
- Remote tool-call arguments are capped at 256 KB and validated as finite JSON before server discovery.
- A remote server may advertise at most 256 tools; the aggregate canonical descriptor set is capped at 2 MB, in addition to the existing per-descriptor 100 KB cap.
- Queue payloads are capped at 1 MB, stored results at 2 MB, and append-only event details at 64 KB.
- Oversized queue results are rejected before the completion update, preserving the current claim rather than silently truncating a result.

## Why

The existing response cap and per-descriptor cap did not bound outbound request bodies, tool-call arguments, total descriptor fan-out, or durable queue payload/result/event growth. A pathological upstream or oversized job could therefore force disproportionate serialization, memory, storage, or inspection work even when each individual descriptor was below its cap.

## Regression coverage

- Oversized remote request rejected before opening a network connection.
- Oversized tool arguments rejected before endpoint discovery.
- Excessive tool count and aggregate descriptor bytes rejected.
- Oversized queue payload rejected without creating a job.
- Oversized result rejected without completing or releasing the worker's live claim.
- Oversized event details rejected before append.

## Explicit remaining boundary

These repository-local limits do not prove DNS-rebinding resistance, remote server tenant isolation, OS/container sandboxing, or live provider behavior. Those require separate transport/runtime and infrastructure verification. No claim of full MCP or agent containment is made from these tests alone.


## Additional worker-process containment

- Worker input is serialized as finite JSON and capped at 1 MB before spawning the runner.
- Runner stdout and stderr are drained concurrently into bounded buffers; exceeding 2 MB on either stream terminates the child.
- The hard deadline and lease heartbeat continue while the child runs. A lost lease, output overflow, or deadline terminates the child, escalating to kill if it does not stop promptly.
- Regression tests use synthetic local child processes for heartbeat, lease loss, deadline, oversized input, and stdout overflow. They do not contact providers or external services.


## Follow-up gap closure — supervisor-safe stdin delivery

A final lifecycle review found that writing even a bounded 1 MB request synchronously could block the worker supervisor if a child stopped reading stdin. That would prevent the lease heartbeat and hard deadline from running. Input delivery now runs in a dedicated bounded-writer thread; the supervisor continues checking deadline, output overflow, and lease renewal, terminates the child on timeout/lost lease, and verifies the writer completes or reports a delivery failure. A regression test uses a synthetic child that deliberately never reads stdin and confirms the hard deadline still terminates it. This remains local-process testing only; no provider or production integration is exercised.
