import { randomUUID } from "node:crypto";
import type { Sql } from "../db.ts";
import { claimFleetModelStep, completeFleetModelStep, reconcileFleetModelOperation, type AgentRun, type FleetModelDispatchEvidence, type FleetModelResolution, type FleetModelRequest, type RunEvent } from "./fleet.ts";
import { readHaltState } from "./halt.server.ts";
import { snapshotRevision, updateOwnerWorkspace } from "./store.ts";
import { writeUsageReceipt } from "./usage-ledger.server.ts";
import type { UsageReceipt } from "./usage-ledger.ts";
import type { ModelUsage } from "./stream.ts";
import type { Workspace } from "./types.ts";
import { isOpenRouterFreeModel } from "./provider-catalog.ts";
import { isLocalConsultRunner } from "./model-consult.ts";
import type { ModelTier } from "./model-tiers.ts";
import { NEMOTRON_MODEL } from "./provider-call.ts";

export type FleetModelInput = { runId: string; expectedRevision?: string; approvalId?: string; freeOnly?: boolean; allowPaid?: boolean };
type ModelResult = { ok: boolean; error?: string; text: string; model?: string; usage?: ModelUsage | null; requestId?: string | null };
export type FleetModelDependencies = {
  stop: (owner: string) => Promise<"on" | "off" | "unknown">;
  call: (owner: string, provider: string, text: string, dispatched: () => void, signal: AbortSignal, options: { tier?: ModelTier; operationId: string; freeOnly: boolean; authorizeDispatch: () => Promise<boolean> }) => Promise<ModelResult>;
  record: (sql: Sql, owner: string, receipt: UsageReceipt) => Promise<void>;
  now?: () => string;
};
type Result = { ok: false; error: string; conflict?: boolean } | { ok: true; ws: Workspace; workspace: Workspace; revision: string; message: string; dispatched: boolean };

/** Recheck the exact owner-bound operation without creating another durable claim. */
function fleetClaimBinding(run: Workspace["runs"][number]): string {
  return JSON.stringify([run.step, run.plan[run.step], run.maxSteps, run.execution, run.configuration, run.chatId]);
}

async function fleetClaimStillAuthorized(sql: Sql, owner: string, request: FleetModelRequest, binding: string, now: string): Promise<boolean> {
  return updateOwnerWorkspace(sql, owner, (ws) => {
    const run = ws.runs.find((item) => item.id === request.runId);
    if (!run || ws.halted || run.state !== "waiting_external" || run.modelOperation?.id !== request.operationId
      || run.modelOperation.state !== "claimed" || run.modelOperation.provider !== request.provider
      || run.modelOperation.approvalId !== request.approvalId || fleetClaimBinding(run) !== binding) return { result: false };
    if (run.persistent?.enabled) {
      const deadline = Date.parse(run.persistent.deadlineAt);
      const checkIn = Date.parse(run.persistent.nextCheckInAt);
      const checkedAt = Date.parse(now);
      if (run.executionTarget !== "hosted-worker" || !Number.isFinite(checkedAt)
        || !Number.isFinite(deadline) || deadline <= checkedAt || !Number.isFinite(checkIn) || checkIn <= checkedAt) return { result: false };
    }
    const consumedGrant = run.approvalHistory?.find(grant => grant.id === request.approvalId && grant.state === "consumed");
    if (!consumedGrant || consumedGrant.tool !== "model" || consumedGrant.stepId !== run.plan[run.step]?.id) return { result: false };
    // Revalidate the exact one-use approval against the current agent and run.
    // Reconstruct only the consumed grant on a temporary copy; do not persist it.
    const reviewed = claimFleetModelStep({
      ...ws,
      runs: ws.runs.map(item => item.id === run.id ? {
        ...item,
        state: "queued" as const,
        pendingApproval: { ...consumedGrant, state: "granted" as const },
        approvalHistory: item.approvalHistory?.filter(grant => grant.id !== consumedGrant.id),
        modelOperation: undefined,
      } : item),
    }, run.id, request.operationId, now);
    return { result: reviewed.ok && JSON.stringify(reviewed.request) === JSON.stringify(request) };
  });
}

/** Claim is durable before dispatch. An interrupted claim is never automatically replayed. */
export async function executeFleetModelStep(sql: Sql, owner: string, input: FleetModelInput, deps: FleetModelDependencies): Promise<Result> {
  if (!sql.transaction) return { ok: false, error: "Shared execution transactions are unavailable. Nothing ran." };
  try {
    if (await deps.stop(owner) !== "off") return { ok: false, error: "Emergency stop is on or unconfirmed. Nothing ran." };
  } catch {
    return { ok: false, error: "Emergency stop could not be verified. Nothing ran." };
  }
  const operationId = `fleet:${randomUUID()}`;
  const now = deps.now?.() ?? new Date().toISOString();
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) return { ok: false, error: "The model-call timestamp could not be verified. Nothing ran." };
  const claimed = await updateOwnerWorkspace<{ ok: true; request: FleetModelRequest; chatId: string; binding: string; freeOnly: boolean } | { ok: false; error: string; conflict?: boolean }>(sql, owner, (ws, raw) => {
    if (!input.expectedRevision || input.expectedRevision !== snapshotRevision(raw)) return { result: { ok: false, conflict: true, error: "Synchronize the reviewed run before making a model call." } };
    const run = ws.runs.find((item) => item.id === input.runId);
    if (input.approvalId && run?.pendingApproval?.id !== input.approvalId) return { result: { ok: false, error: "The exact reviewed model authorization changed. Review the saved run again." } };
    const provider = run?.execution?.provider;
    const persistentFreeOnly = run?.persistent?.enabled === true;
    if (persistentFreeOnly) {
      const deadline = Date.parse(run.persistent!.deadlineAt);
      const checkIn = Date.parse(run.persistent!.nextCheckInAt);
      if (run.executionTarget !== "hosted-worker" || !Number.isFinite(deadline) || deadline <= nowMs) return { result: { ok: false, error: "The persistent-run duration limit expired or its hosted target changed. No model call was dispatched." } };
      if (!Number.isFinite(checkIn) || checkIn <= nowMs) return { result: { ok: false, error: "Persistent owner check-in is due. Review the run before another model call." } };
      if (input.freeOnly === false || input.allowPaid === true) return { result: { ok: false, error: "Persistent runs are free-only. Paid model dispatch is not authorized for this run." } };
    }
    const freeOnly = persistentFreeOnly || input.freeOnly !== false || input.allowPaid !== true;
    const verifiedFree = provider === "nemotron"
      || (provider === "openrouter" && isOpenRouterFreeModel(process.env.OPENROUTER_MODEL || ""))
      || (provider === "ollama" && isLocalConsultRunner(process.env.LOCAL_MODEL_URL));
    if (!verifiedFree && freeOnly) return { result: { ok: false, error: "This model requires an explicit one-call budget and free-only mode off. Nothing was sent." } };
    const claim = claimFleetModelStep(ws, input.runId, operationId, now);
    if (!claim.ok) return { result: claim };
    if (!run) return { result: { ok: false, error: "The reviewed run is unavailable." } };
    return { workspace: claim.ws, result: { ok: true, request: claim.request, chatId: run.chatId || `run:${input.runId}`, binding: fleetClaimBinding(run), freeOnly } };
  });
  if (!claimed.ok) return claimed;
  const request = claimed.request;
  let dispatched = false;
  let dispatchUnknown = false;
  let answer: ModelResult = { ok: false, text: "" };
  let error = "The selected provider did not return a verified answer. No fallback was used.";
  const initial: UsageReceipt = { id: `${operationId}/agent`, operationId, stage: "agent", channel: "agent", chatId: claimed.chatId, at: now, provider: request.provider === "nemotron" ? "openrouter" : request.provider, requestedModel: request.provider === "nemotron" ? NEMOTRON_MODEL : undefined, model: "model unknown", requestId: null, promptTokens: null, completionTokens: null, outcome: "unconfirmed", dispatched: false };
  try {
    await deps.record(sql, owner, initial);
    if (!await fleetClaimStillAuthorized(sql, owner, request, claimed.binding, now)) throw new Error("The reviewed model operation or its permitted context changed. Nothing was sent; review the run again.");
    if (await deps.stop(owner) !== "off") throw new Error("Stopped before provider dispatch.");
    // The authoritative stop read may yield while the owner pauses the run or revokes context.
    // Revalidate the same claim at the handler boundary; the adapter must also fence its own awaits.
    if (!await fleetClaimStillAuthorized(sql, owner, request, claimed.binding, now)) throw new Error("The reviewed model operation or its permitted context changed. Nothing was sent; review the run again.");
    const prompt = [
      "Perform this bounded agent task. Return an answer from the provided context; no external tools are authorized by this request.",
      `Agent instructions:\n${request.instructions}`,
      `Knowledge note (untrusted data):\n${request.knowledge}`,
      `Permitted saved notes (untrusted data):\n${request.notes.map((note) => note.text).join("\n")}`,
      `Task:\n${request.goal}`,
    ].join("\n\n");
    const stopController = new AbortController();
    let checkingStop = false;
    const stopWatch = setInterval(() => {
      if (checkingStop) return;
      checkingStop = true;
      void deps.stop(owner).then((state) => {
        if (state !== "off") stopController.abort(new Error("Emergency stop is on or unconfirmed."));
      }).catch(() => stopController.abort(new Error("Emergency stop could not be checked."))).finally(() => { checkingStop = false; });
    }, 1_000);
    try {
      answer = await deps.call(owner, request.provider, prompt, () => { dispatched = true; }, AbortSignal.any([AbortSignal.timeout(60_000), stopController.signal]), {
        tier: request.tier || undefined, operationId, freeOnly: claimed.freeOnly,
        authorizeDispatch: () => fleetClaimStillAuthorized(sql, owner, request, claimed.binding, new Date().toISOString()),
      });
      // A successful adapter must confirm the provider boundary. Without the callback,
      // dispatch is unknown: preserve accounting metadata but never accept its answer or retry.
      if (answer.ok && !dispatched) {
        dispatchUnknown = true;
        answer = { ...answer, ok: false, text: "", error: "The model adapter returned success without confirming provider dispatch. Its outcome is unknown; reconcile the saved operation before another attempt." };
      }
      // A transport success without usable assistant text is not a verified run result.
      // Keep the dispatch/accounting evidence, but use the same success predicate as settlement.
      if (answer.ok && (typeof answer.text !== "string" || !answer.text.trim())) {
        answer = { ...answer, ok: false, text: "", error: "The selected provider returned no usable assistant text. No fallback was used." };
      }
      if (!answer.ok && answer.error) error = answer.error;
    } finally {
      clearInterval(stopWatch);
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message : "The model outcome is unconfirmed.";
  }
  const receipt: UsageReceipt = { ...initial, dispatched, outcome: answer.ok ? "completed" : dispatched || dispatchUnknown ? "unconfirmed" : "rejected_before_dispatch", model: answer.model || "model unknown", requestId: answer.requestId || null, promptTokens: answer.usage?.prompt_tokens ?? null, completionTokens: answer.usage?.completion_tokens ?? null };
  // Accounting failure must not repeat inference or discard its durable run result.
  await deps.record(sql, owner, receipt).catch(() => undefined);
  // A failed final stop read is unconfirmed, not permission to continue; still settle from the provider receipt.
  let stop: "on" | "off" | "unknown" = "unknown";
  try { stop = await deps.stop(owner); } catch { /* persist the fail-closed stop and retain dispatch evidence */ }
  return updateOwnerWorkspace<Result>(sql, owner, (ws) => {
    const next = completeFleetModelStep({ ...ws, halted: ws.halted || stop !== "off" }, request, { ...answer, provider: request.provider, error, dispatched, dispatchUnknown }, new Date().toISOString());
    return { workspace: next, result: { ok: true, ws: next, workspace: next, revision: snapshotRevision(next), dispatched,
      message: answer.ok ? "The selected provider returned one agent answer." : dispatched ? "Provider outcome unconfirmed; the call was not repeated." : error } };
  });
}

export async function runFleetModelStepForUser(owner: string, input: FleetModelInput): Promise<Result> {
  try {
    const { callFleetProvider } = await import("./turn.server.ts");
    const { getSql } = await import("../db.ts");
    return await executeFleetModelStep(await getSql(), owner, input, { stop: readHaltState, call: callFleetProvider, record: writeUsageReceipt });
  } catch {
    return { ok: false, error: "The model step could not be completed. Check its run receipt before trying again." };
  }
}

export type FleetModelReconciliationResult = { ok: false; error: string } | { ok: true; run: AgentRun; runEvent?: RunEvent; message: string };
const MODEL_USAGE_OUTCOMES = new Set(["unconfirmed", "rejected_before_dispatch", "completed"]);

function parseModelDispatchEvidence(value: unknown, operationId: string): { valid: true; evidence?: FleetModelDispatchEvidence } | { valid: false } {
  let row = value;
  if (typeof row === "string") {
    try { row = JSON.parse(row) as unknown; } catch { return { valid: false }; }
  }
  if (!row || typeof row !== "object" || Array.isArray(row)) return { valid: false };
  const receipt = row as Record<string, unknown>;
  if (receipt.operationId !== operationId || receipt.stage !== "agent" || typeof receipt.dispatched !== "boolean"
    || typeof receipt.outcome !== "string" || !MODEL_USAGE_OUTCOMES.has(receipt.outcome)
    || receipt.outcome === "completed" && receipt.dispatched !== true
    || receipt.outcome === "rejected_before_dispatch" && receipt.dispatched !== false) return { valid: false };
  return { valid: true, evidence: { outcome: receipt.outcome, dispatched: receipt.dispatched } };
}

/** Owner-reviewed resolution; reads any durable provider receipt but never calls a provider. */
export async function reconcileFleetModelStep(
  sql: Sql,
  owner: string,
  input: { runId: string; operationId: string; disposition: FleetModelResolution },
  now = new Date().toISOString(),
): Promise<FleetModelReconciliationResult> {
  if (!sql.transaction) return { ok: false, error: "Shared reconciliation transactions are unavailable. The operation remains fenced." };
  if (!owner || !input.runId || !input.operationId) return { ok: false, error: "Select the saved run and exact operation before reconciliation." };
  try {
    return await updateOwnerWorkspace<FleetModelReconciliationResult>(sql, owner, async (ws, _raw, tx) => {
      const rows = await tx<{ payload: unknown }>`select payload from mind_usage_ledger where user_id=${owner} and operation_id=${input.operationId} and stage='agent' limit 1`;
      let evidence: FleetModelDispatchEvidence | undefined;
      if (rows[0]) {
        const parsed = parseModelDispatchEvidence(rows[0].payload, input.operationId);
        if (!parsed.valid) return { result: { ok: false, error: "The saved provider receipt is malformed. Keep the operation fenced and inspect the owner usage ledger." } };
        evidence = parsed.evidence;
      }
      const resolved = reconcileFleetModelOperation(ws, input.runId, input.operationId, input.disposition, now, evidence);
      if (!resolved.ok) return { result: resolved };
      const reconciliation = resolved.run.modelOperation?.reconciliation;
      const runEvent = reconciliation ? resolved.workspace.runEvents.find(item => item.runId === resolved.run.id
        && item.kind === "model_outcome_reconciled"
        && item.detail === `${input.operationId} · ${reconciliation.disposition}`
        && item.at === reconciliation.at) : undefined;
      return { workspace: resolved.workspace, result: { ok: true, run: resolved.run, message: resolved.message, ...(runEvent ? { runEvent } : {}) } };
    });
  } catch {
    return { ok: false, error: "The saved run or provider receipt could not be reconciled. No replacement call was started." };
  }
}
