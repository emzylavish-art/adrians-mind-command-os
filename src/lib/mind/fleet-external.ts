import type { Sql } from "../db.ts";
import { agentRunCapacity, fleetRunCapacity, hasUnresolvedRunOutcome, reconcileFleetExternalOperation, tickFleet, type AgentRun, type FleetExternalRequest, type FleetExternalResolution, type RunEvent } from "./fleet.ts";
import { updateOwnerWorkspace } from "./store.ts";
import type { Workspace } from "./types.ts";

export type ExternalFleetAction = "model" | "gmail_read" | "gmail_send";
export type ExternalFleetRequest = FleetExternalRequest & { action: ExternalFleetAction; accountId?: string };
export type ExternalFleetOutcome =
  | { ok: true; text: string; provider: string; model: string }
  | { ok: true; text: string; accountId: string; operationId: string }
  | { ok: false; error: string; outcome?: "not_sent" | "rejected" | "unknown"; retryable?: boolean };
export type ExternalFleetResult = { ok: boolean; error?: string; run?: AgentRun };
export type ExternalFleetReconciliationResult = { ok: false; error: string } | { ok: true; run: AgentRun; runEvent?: RunEvent; message: string };

/** Durable owner-scoped reconciliation. It reads and updates Fleet state but has no provider dispatcher. */
export async function reconcileExternalFleetOperationForUser(
  sql: Sql,
  ownerId: string,
  input: { runId: string; operationId: string; disposition: FleetExternalResolution },
  now = new Date().toISOString(),
): Promise<ExternalFleetReconciliationResult> {
  if (!sql.transaction) return { ok: false, error: "Shared reconciliation transactions are unavailable. The operation remains fenced." };
  if (!ownerId || !input.runId || !input.operationId) return { ok: false, error: "Select the saved run and exact external operation before reconciliation." };
  try {
    return await updateOwnerWorkspace<ExternalFleetReconciliationResult>(sql, ownerId, current => {
      const resolved = reconcileFleetExternalOperation(current, input.runId, input.operationId, input.disposition, now);
      if (!resolved.ok) return { result: resolved };
      const reconciliation = resolved.run.externalOperation?.reconciliation;
      const runEvent = reconciliation ? resolved.workspace.runEvents.find(item => item.runId === resolved.run.id
        && item.kind === "external_operation_reconciled"
        && item.detail === `${input.operationId} · ${reconciliation.disposition}`
        && item.at === reconciliation.at) : undefined;
      return { workspace: resolved.workspace, result: { ok: true, run: resolved.run, message: resolved.message, ...(runEvent ? { runEvent } : {}) } };
    });
  } catch {
    return { ok: false, error: "The saved external operation could not be reconciled. It remains fenced; no provider call was started." };
  }
}

function unresolvedOutcome(error: string): ExternalFleetOutcome {
  return { ok: false, error, outcome: "unknown" };
}

/** Reject malformed adapter data without converting an uncertain side effect into a safe failure. */
function normalizeExternalOutcome(value: unknown): ExternalFleetOutcome {
  if (!value || typeof value !== "object" || Array.isArray(value)) return unresolvedOutcome("The connected adapter returned an invalid result. Reconcile its outcome before another attempt.");
  const row = value as Record<string, unknown>;
  if (row.ok === false) {
    const disposition = row.outcome === "not_sent" || row.outcome === "rejected" ? row.outcome : "unknown";
    return {
      ok: false,
      error: typeof row.error === "string" && row.error.trim() ? row.error.slice(0, 500) : "The connected adapter did not confirm a usable result.",
      outcome: disposition,
      ...(typeof row.retryable === "boolean" ? { retryable: row.retryable } : {}),
    };
  }
  if (row.ok !== true) return unresolvedOutcome("The connected adapter returned an invalid result. Reconcile its outcome before another attempt.");

  const modelShape = "provider" in row || "model" in row;
  const gmailShape = "accountId" in row || "operationId" in row;
  if (typeof row.text !== "string" || !row.text.trim() || modelShape === gmailShape) {
    return unresolvedOutcome("The connected adapter returned an invalid success receipt. Reconcile its outcome before another attempt.");
  }
  if (modelShape) {
    if (typeof row.provider !== "string" || !row.provider.trim() || typeof row.model !== "string" || !row.model.trim()) {
      return unresolvedOutcome("The model adapter returned an invalid provider receipt. Reconcile its outcome before another attempt.");
    }
    return { ok: true, text: row.text, provider: row.provider, model: row.model };
  }
  if (typeof row.accountId !== "string" || !row.accountId.trim() || typeof row.operationId !== "string" || !row.operationId.trim()) {
    return unresolvedOutcome("The Gmail adapter returned an invalid operation receipt. Reconcile its outcome before another attempt.");
  }
  return { ok: true, text: row.text, accountId: row.accountId, operationId: row.operationId };
}

/**
 * Durable, owner-scoped dispatch. A crash after claim is an unknown operation,
 * never an expired lease that another worker may silently replay.
 */
export async function runExternalFleetStep(
  sql: Sql,
  ownerId: string,
  input: { runId: string; approvalId: string },
  deps: {
    stop: () => Promise<"on" | "off" | "unknown">;
    execute: (request: ExternalFleetRequest) => Promise<ExternalFleetOutcome>;
    now?: () => string;
    id?: () => string;
  },
): Promise<ExternalFleetResult> {
  if (!ownerId || !input.runId || !input.approvalId) return { ok: false, error: "Select a saved run and its exact authorization." };
  try {
    if (await deps.stop() !== "off") return { ok: false, error: "Emergency stop is on or cannot be verified. Nothing was dispatched." };
  } catch {
    return { ok: false, error: "Emergency stop could not be verified. Nothing was dispatched." };
  }
  const now = deps.now ?? (() => new Date().toISOString());
  const at = now();
  type Claim = { snapshot: Workspace; original: AgentRun; operationId: string; request: ExternalFleetRequest };
  const claim = await updateOwnerWorkspace<Claim | ExternalFleetResult>(sql, ownerId, current => {
    const run = current.runs.find(item => item.id === input.runId);
    if (!run) return { result: { ok: false, error: "This run is not saved for the signed-in owner. Wait for sync, then retry." } };
    if (current.halted || ["paused", "canceled", "failed", "completed"].includes(run.state)) return { result: { ok: false, error: "The run is stopped or finished. No external action was started.", run } };
    const agent = current.agents.find(item => item.id === run.agentId && !item.archived);
    if (!agent) return { result: { ok: false, error: "This agent is unavailable. No external action was started.", run } };
    if (hasUnresolvedRunOutcome(run)) return { result: { ok: false, error: "An earlier dispatch outcome is unresolved. Reconcile it before any replacement operation.", run } };
    const capacity = agentRunCapacity(current, agent.id, at, run.id);
    if (!capacity.available) return { result: { ok: false, error: `Agent concurrent-run limit reached (${capacity.active}/${capacity.limit}). Wait for an active run to finish.`, run } };
    const workspaceCapacity = fleetRunCapacity(current, at, run.id);
    if (!workspaceCapacity.available) return { result: { ok: false, error: `Workspace active-run limit reached (${workspaceCapacity.active}/${workspaceCapacity.limit}). This operation remains pending until a slot opens.`, run } };
    const grant = run.pendingApproval;
    if (!grant || grant.id !== input.approvalId || grant.state !== "granted" || grant.expiresAt <= at) return { result: { ok: false, error: "The exact saved authorization is missing or expired. Review the action again.", run } };
    const tool = run.plan[run.step]?.tool;
    if (tool !== "model" && tool !== "gmail_read" && tool !== "gmail_send") return { result: { ok: false, error: "This step uses the local worker. No connected action was dispatched.", run } };
    let captured: ExternalFleetRequest | undefined;
    const isolated = { ...current, runs: [{ ...run, state: "queued" as const, workerId: null, leaseUntil: null }] };
    const checked = tickFleet(isolated, {
      now: at, workerId: "external-claim", capacityRuns: current.runs,
      model: request => { captured = { ...request, action: "model" }; return { ok: false, error: "Dispatch reserved.", outcome: "not_sent" }; },
      gmail: request => { captured = request; return { ok: false, error: "Dispatch reserved.", outcome: "not_sent" }; },
    });
    const validated = checked.runs[0]!;
    if (!captured) return { workspace: { ...current, runs: current.runs.map(item => item.id === run.id ? validated : item) }, result: { ok: false, error: validated.error || "This operation did not pass validation.", run: validated } };
    const operationId = (deps.id ?? (() => crypto.randomUUID()))();
    const claimed: AgentRun = { ...validated, state: "running", error: "", workerId: "external-dispatch", leaseUntil: null, externalOperation: { id: operationId, stepId: run.plan[run.step]!.id, state: "dispatching", startedAt: at } };
    return {
      workspace: { ...current, runs: current.runs.map(item => item.id === run.id ? claimed : item) },
      result: { snapshot: isolated, original: run, request: captured, operationId },
    };
  });
  if (!("request" in claim)) return claim;

  // Recheck cancellation and stop after the claim is durable, immediately before dispatch.
  // A read error fails closed; execute() has not run yet, so this remains a known no-dispatch.
  let stopped = true;
  try { stopped = await deps.stop() !== "off"; } catch { /* fail closed before adapter invocation */ }
  const ready = await updateOwnerWorkspace(sql, ownerId, current => {
    const run = current.runs.find(item => item.id === input.runId);
    const allowed = !stopped && !current.halted && run?.state === "running" && run.externalOperation?.id === claim.operationId && run.externalOperation.state === "dispatching";
    if (allowed) return { result: true };
    if (!run || run.externalOperation?.id !== claim.operationId) return { result: false };
    const canceled: AgentRun = { ...run, state: "canceled", error: "Stopped before external dispatch. Nothing was sent.", updatedAt: now(), externalOperation: { ...run.externalOperation, state: "failed", finishedAt: now() } };
    return { result: false, workspace: { ...current, runs: current.runs.map(item => item.id === run.id ? canceled : item) } };
  });
  let outcome: ExternalFleetOutcome;
  if (!ready) outcome = { ok: false, error: "Stopped before external dispatch. Nothing was sent.", outcome: "not_sent" };
  else {
    try { outcome = normalizeExternalOutcome(await deps.execute(claim.request)); }
    catch { outcome = unresolvedOutcome("The connected operation stopped after dispatch. Its outcome is unknown; reconcile it before retrying."); }
  }
  const finishedAt = now();
  return updateOwnerWorkspace<ExternalFleetResult>(sql, ownerId, current => {
    const saved = current.runs.find(item => item.id === input.runId);
    if (!saved || saved.externalOperation?.id !== claim.operationId) return { result: { ok: false, error: "The operation result could not be attached to its run. Its dispatch must be reconciled." } };
    const replay = tickFleet(claim.snapshot, {
      now: at, workerId: "external-claim",
      model: () => outcome.ok && "provider" in outcome ? outcome : {
        ok: false, error: outcome.ok ? "The provider returned the wrong receipt type." : outcome.error,
        outcome: outcome.ok ? "unknown" : outcome.outcome,
      },
      gmail: () => outcome.ok && "accountId" in outcome ? outcome : {
        ok: false, error: outcome.ok ? "The mailbox returned the wrong receipt type." : outcome.error,
        outcome: outcome.ok ? "unknown" : outcome.outcome,
      },
    });
    const applied = replay.runs[0]!;
    const succeeded = outcome.ok && applied.step > claim.original.step;
    const knownFailure = !outcome.ok && (outcome.outcome === "not_sent" || outcome.outcome === "rejected");
    const unknown = !succeeded && !knownFailure;
    const notSent = !outcome.ok && outcome.outcome === "not_sent";
    const reviewable = notSent && !outcome.ok && outcome.retryable !== false;
    const changed = saved.goal !== claim.original.goal || JSON.stringify(saved.plan) !== JSON.stringify(claim.original.plan) || JSON.stringify(saved.configuration) !== JSON.stringify(claim.original.configuration);
    const canceled = saved.state === "canceled" || current.halted;
    const nextRun: AgentRun = {
      ...saved, step: succeeded ? applied.step : saved.step,
      result: applied.result, stepResults: applied.stepResults, approvalHistory: applied.approvalHistory,
      pendingApproval: undefined, approvedActions: [], workerId: null, leaseUntil: null, updatedAt: finishedAt,
      state: canceled ? "canceled" : changed ? "paused" : succeeded ? "queued" : reviewable ? "paused" : "failed",
      stopDispatchOutcome: canceled ? unknown ? "outcome_unknown" : succeeded || saved.stepResults?.length ? "confirmed_result" : notSent ? "not_dispatched" : saved.stopDispatchOutcome : saved.stopDispatchOutcome,
      error: canceled ? "Cancellation was requested. Review the recorded dispatch result; cancellation does not undo an external action." : changed ? "The run changed during dispatch. Its receipt is retained; review it before resuming." : succeeded ? "" : reviewable ? `${applied.error} Resume explicitly after resolving the refusal, then review a fresh tool authorization.` : applied.error,
      externalOperation: { ...saved.externalOperation, state: unknown ? "unknown" : succeeded ? "succeeded" : notSent ? "not_sent" : "failed", finishedAt },
    };
    const detail = succeeded ? "External step returned a verified provider receipt; the overall objective remains unverified." : nextRun.error;
    return {
      workspace: { ...current, runs: current.runs.map(run => run.id === nextRun.id ? nextRun : run), runEvents: [{ id: `external-${claim.operationId}`, runId: nextRun.id, at: finishedAt, kind: succeeded ? "tool_result" : unknown ? "outcome_unknown" : "failed", detail: detail.slice(0, 500) }, ...current.runEvents].slice(0, 400) },
      result: { ok: succeeded, run: nextRun, ...(succeeded ? {} : { error: nextRun.error }) },
    };
  });
}
