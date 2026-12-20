# Agent execution contracts

**Status:** implemented and covered by deterministic contract tests. This describes the browser/local Fleet task model; it does not assert that a hosted worker or provider is live.

## Runtime schemas

The versioned runtime contracts live in `src/lib/mind/fleet-contracts.ts` and are enforced by the Fleet normalizer and enqueue path in `src/lib/mind/fleet.ts`.

| Contract | Boundaries and fields | Enforcement point |
|---|---|---|
| Task request and record | Nonblank agent/run IDs; trimmed goal of 1–2,000 characters; root depth `0` has no parent; delegated depth `1` names a parent; task state, step budget and at most eight planned steps are bounded. | `enqueueRun()` validates before it adds a run; `readFleet()` validates persisted task cores before exposing them to execution. |
| Agent definition | Name, role, instructions/version, tool allowlist, project/memory scope, approval mode and step budget are typed and bounded. Empty/unsupported tool lists are rejected. This record contains no credentials. | `readFleet()` validates each normalized registry entry; malformed entries are omitted rather than treated as capable agents. |
| Planned tool call | Only the registered Fleet tool IDs; bounded dependency IDs, input fields and recipient lists; one declared input source at most. | `readPlan()` validates the normalized plan. A malformed plan is rejected as a whole and cannot be dispatched. |
| Approval | One supported tool, exact step, binding, destination, request/expiry timestamps and a known one-use state. | `readApproval()` rejects malformed or unparseable grants; a rejected grant cannot be approved or dispatched. Legacy `approvedActions` remain non-authoritative. |
| Tool result | Bounded text/output, record IDs, source evidence and provider receipt. Status is limited to `success` or `empty`. | `readStepResults()` validates each normalized result and caps the retained result list. |
| Run evidence | Version `1`, exact run identity, validated step results, optional verification/completion/external-operation evidence. Completion can only say that execution finished/budget ended/no results; its objective is forced to `unverified`. | `readAgentRunEvidence()` validates the evidence envelope while reading a saved run. An invalid external operation is retained as `unknown`, not cleared into a replayable state. |

## Trust boundaries

- A valid schema is a shape/size check, **not** permission to call a tool. The executor still checks the live agent allowlist, pinned configuration, project and memory ceiling, exact approval binding, emergency stop, lease and runtime adapter before dispatch.
- Approval requests are one-use and destination-bound. Parsing an approval never changes `requested` into `granted`.
- A provider response, citation list, successful tool call, or run completion is not proof that the task objective is true. Objective completion remains unverified unless a separate verification path supplies a result.
- Unknown or malformed data is not repaired into broader authority. Unsupported tool IDs are not added to the allowlist; invalid plans are not partially dispatched; invalid approvals are not retained as grants.
- The browser/local workspace remains a compatibility snapshot. These schemas do not replace owner authentication, server-side revision checks, or database constraints.

## Limits not closed by this change

The separate backlog items for an agent registry with explicit permission tiers, spend/concurrency budgets, enforceable cross-agent concurrency, specialist dispatch/result-claim validation, and runtime readiness remain open. The existing tool list, approval policy and `maxSteps` are not a substitute for those controls. Hosted availability and real provider connectivity still require their own runtime evidence.

## Verification

`src/lib/mind/fleet-contracts.test.ts` covers valid and invalid request, agent, tool-call, approval, result and evidence records, including depth binding, unknown capabilities, expired/malformed approvals and objective-verification honesty. Fleet, approval, scheduling, store and workspace regressions are also run alongside it; the local host is Node 20.20.2, which does not support the repository's `--experimental-strip-types` test-runner option, so the focused TypeScript suite was executed using a temporary transpile-only loader. The loader is not part of the product or commit.
