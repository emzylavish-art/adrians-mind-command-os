import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sql } from "../db.ts";
import {
  addCustomAgent,
  approveRunAction,
  claimFleetModelStep,
  completeFleetModelStep,
  enqueueRun,
  hasUnresolvedRunOutcome,
  modelCallsUsedForRun,
  readFleet,
  reconcileFleetModelOperation,
  resumeRun,
  tickFleet,
} from "./fleet.ts";
import { reconcileFleetModelStep } from "./fleet-model.server.ts";
import { preserveServerRunAuthority } from "./store.ts";
import { emptyWorkspace } from "./workspace.ts";
import type { Workspace } from "./types.ts";

const NOW = "2026-12-16T12:00:00.000Z";
const LATER = "2026-12-16T12:03:00.000Z";

function uncertainRun(maxModelCalls = 1) {
  const made = addCustomAgent(emptyWorkspace(), {
    name: "Reconciliation fixture", instructions: "Use the reviewed provider only", tools: ["model"],
    chatProvider: "gemini", maxModelCalls,
  }, NOW);
  if (!made.ok) throw Error(made.error);
  const queued = enqueueRun(made.ws, made.agent.id, "Draft one bounded answer", NOW);
  if (!queued.ok) throw Error(queued.error);
  const reviewed = tickFleet(queued.ws, { now: NOW, workerId: "reviewer" });
  const request = reviewed.runs[0]!.pendingApproval!;
  const approved = approveRunAction(reviewed, queued.run.id, request.id, NOW);
  const claim = claimFleetModelStep(approved, queued.run.id, "fleet:fixture-operation", NOW);
  if (!claim.ok) throw Error(claim.error);
  const ws = completeFleetModelStep(claim.ws, claim.request, {
    ok: false, provider: "gemini", error: "Provider response was lost", dispatched: true,
  }, NOW);
  assert.equal(ws.runs[0]!.modelOperation?.state, "uncertain");
  return { ws, run: ws.runs[0]!, agentId: made.agent.id };
}

test("persisted model reconciliation must have a valid matching timestamp before it can settle", () => {
  const fixture = uncertainRun();
  const validSource = {
    ...fixture.run,
    modelOperation: {
      ...fixture.run.modelOperation!, state: "reconciled_not_sent" as const,
      reconciliation: { disposition: "confirmed_not_sent" as const, at: LATER },
    },
  };
  const valid = readFleet({ runs: [validSource] }).runs[0]!;
  assert.equal(valid.modelOperation?.state, "reconciled_not_sent");
  assert.equal(valid.modelOperation?.reconciliation?.at, LATER);
  assert.equal(hasUnresolvedRunOutcome(valid), false);

  const invalidTime = readFleet({ runs: [{
    ...validSource,
    modelOperation: { ...validSource.modelOperation, reconciliation: { disposition: "confirmed_not_sent", at: "not-a-date" } },
  }] }).runs[0]!;
  assert.equal(invalidTime.modelOperation?.state, "uncertain");
  assert.equal(invalidTime.modelOperation?.reconciliation, undefined);
  assert.equal(hasUnresolvedRunOutcome(invalidTime), true);

  const wrongDisposition = readFleet({ runs: [{
    ...validSource,
    modelOperation: { ...validSource.modelOperation, reconciliation: { disposition: "confirmed_dispatched_no_result", at: LATER } },
  }] }).runs[0]!;
  assert.equal(wrongDisposition.modelOperation?.state, "uncertain");
  assert.equal(wrongDisposition.modelOperation?.reconciliation, undefined);
  assert.equal(hasUnresolvedRunOutcome(wrongDisposition), true);

  const unsettled = readFleet({ runs: [{
    ...fixture.run,
    modelOperation: { ...fixture.run.modelOperation!, reconciliation: { disposition: "confirmed_not_sent", at: LATER } },
  }] }).runs[0]!;
  assert.equal(unsettled.modelOperation?.state, "uncertain");
  assert.equal(unsettled.modelOperation?.reconciliation, undefined);
});

function database(ws: Workspace, receipt?: unknown) {
  let snapshot = JSON.stringify(ws);
  const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = strings.join(" ");
    if (query.includes("select payload from mind_snapshot")) return [{ payload: JSON.parse(snapshot) }];
    if (query.includes("select payload from mind_usage_ledger")) return receipt === undefined ? [] : [{ payload: receipt }];
    if (query.includes("insert into mind_snapshot") && values.length === 2) snapshot = String(values[1]);
    return [];
  }) as Sql;
  sql.query = async () => [];
  let tail = Promise.resolve();
  sql.transaction = async fn => {
    const previous = tail;
    let release!: () => void;
    tail = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try { return await fn(sql); } finally { release(); }
  };
  return { sql, read: () => JSON.parse(snapshot) as Workspace, write: (next: Workspace) => { snapshot = JSON.stringify(next); } };
}

test("owner reconciliation as not-sent releases the reserved slot and requires fresh approval", () => {
  const fixture = uncertainRun(2);
  const withUnknownStop = {
    ...fixture.ws,
    runs: fixture.ws.runs.map(run => ({ ...run, stopDispatchOutcome: "outcome_unknown" as const })),
  };
  const result = reconcileFleetModelOperation(withUnknownStop, fixture.run.id, "fleet:fixture-operation", "confirmed_not_sent", LATER);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.run.modelOperation?.state, "reconciled_not_sent");
  assert.equal(result.run.modelOperation?.reconciliation?.disposition, "confirmed_not_sent");
  assert.equal(result.run.state, "paused");
  assert.equal(result.run.stopDispatchOutcome, "not_dispatched");
  assert.equal(hasUnresolvedRunOutcome(result.run), false);
  assert.equal(modelCallsUsedForRun(result.run), 0);
  const resumedSnapshot = { ...result.run, state: "queued" as const, modelOperation: undefined };
  const preservedResume = preserveServerRunAuthority([result.run], [resumedSnapshot])[0]!;
  assert.equal(preservedResume.state, "queued", "the server-owned not-sent resolution permits an explicit resume");
  assert.equal(preservedResume.modelOperation?.state, "reconciled_not_sent", "client snapshots cannot erase the reconciliation receipt");

  const resumed = resumeRun(result.workspace, fixture.run.id, LATER);
  const freshReview = tickFleet(resumed, { now: LATER, workerId: "fresh-review" });
  const freshApproval = freshReview.runs[0]!.pendingApproval!;
  assert.notEqual(freshApproval.id, fixture.run.approvalHistory?.[0]?.id);
  const freshGrant = approveRunAction(freshReview, fixture.run.id, freshApproval.id, LATER);
  const freshClaim = claimFleetModelStep(freshGrant, fixture.run.id, "fleet:second-operation", LATER);
  assert.equal(freshClaim.ok, true, "a confirmed not-sent operation can proceed only through a new exact approval and claim");
});

test("owner reconciliation as dispatched closes the run and permanently consumes the slot", () => {
  const fixture = uncertainRun(1);
  const result = reconcileFleetModelOperation(fixture.ws, fixture.run.id, "fleet:fixture-operation", "confirmed_dispatched_no_result", LATER);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.run.modelOperation?.state, "reconciled_dispatched");
  assert.equal(result.run.modelOperation?.reconciliation?.disposition, "confirmed_dispatched_no_result");
  assert.equal(result.run.state, "failed");
  assert.equal(hasUnresolvedRunOutcome(result.run), false);
  assert.equal(modelCallsUsedForRun(result.run), 1);
  assert.deepEqual(preserveServerRunAuthority([result.run], [{ ...result.run, state: "queued", modelOperation: undefined }])[0], result.run,
    "a client snapshot cannot reopen a reconciled dispatched operation");

  const tamperedForDefenseInDepth = {
    ...result.workspace,
    runs: result.workspace.runs.map(run => run.id === fixture.run.id ? { ...run, state: "queued" as const } : run),
  };
  const retry = claimFleetModelStep(tamperedForDefenseInDepth, fixture.run.id, "fleet:must-not-replay", LATER);
  assert.equal(retry.ok, false);
  if (!retry.ok) assert.match(retry.error, /cannot be repeated/);
});

test("a stale claimed operation waits for the execution window unless a final provider receipt exists", () => {
  const fixture = uncertainRun();
  const claimed = {
    ...fixture.ws,
    runs: fixture.ws.runs.map(run => ({
      ...run,
      modelOperation: run.modelOperation ? { ...run.modelOperation, state: "claimed" as const } : undefined,
    })),
  };
  const tooSoon = reconcileFleetModelOperation(claimed, fixture.run.id, "fleet:fixture-operation", "confirmed_not_sent", "2026-12-16T12:00:30.000Z");
  assert.equal(tooSoon.ok, false);
  if (!tooSoon.ok) assert.match(tooSoon.error, /Wait at least two minutes/);
  const finalNotSentReceipt = reconcileFleetModelOperation(
    claimed, fixture.run.id, "fleet:fixture-operation", "confirmed_not_sent", "2026-12-16T12:00:30.000Z",
    { outcome: "rejected_before_dispatch", dispatched: false },
  );
  assert.equal(finalNotSentReceipt.ok, true, "a durable final pre-dispatch receipt is sufficient to resolve early");
});

test("provider dispatch evidence cannot be reconciled against its recorded disposition", () => {
  const fixture = uncertainRun();
  const malformedSuccess = reconcileFleetModelOperation(
    fixture.ws, fixture.run.id, "fleet:fixture-operation", "confirmed_dispatched_no_result", LATER,
    { outcome: "completed", dispatched: false },
  );
  assert.equal(malformedSuccess.ok, false);
  if (!malformedSuccess.ok) assert.match(malformedSuccess.error, /contradicts its dispatch flag/);
  const dispatchedConflict = reconcileFleetModelOperation(
    fixture.ws, fixture.run.id, "fleet:fixture-operation", "confirmed_not_sent", LATER,
    { outcome: "unconfirmed", dispatched: true },
  );
  assert.equal(dispatchedConflict.ok, false);
  if (!dispatchedConflict.ok) assert.match(dispatchedConflict.error, /records a dispatch/);
  const refusedConflict = reconcileFleetModelOperation(
    fixture.ws, fixture.run.id, "fleet:fixture-operation", "confirmed_dispatched_no_result", LATER,
    { outcome: "rejected_before_dispatch", dispatched: false },
  );
  assert.equal(refusedConflict.ok, false);
  if (!refusedConflict.ok) assert.match(refusedConflict.error, /confirms a pre-dispatch refusal/);
});

test("persistent-run checkpoints release a confirmed non-dispatch and count a confirmed dispatch once", () => {
  const fixture = uncertainRun();
  const persistent = {
    ...fixture.run,
    persistent: {
      enabled: true as const, startedAt: NOW, deadlineAt: "2026-12-16T13:00:00.000Z", checkInMinutes: 15 as const,
      nextCheckInAt: "2026-12-16T12:15:00.000Z", maxModelCalls: 1, modelCallsUsed: 1, freeOnly: true as const, lastCheckpointAt: NOW,
    },
    modelOperation: { ...fixture.run.modelOperation!, budgetCounted: true },
  };
  const ws = { ...fixture.ws, runs: fixture.ws.runs.map(run => run.id === persistent.id ? persistent : run) };
  const notSent = reconcileFleetModelOperation(ws, persistent.id, "fleet:fixture-operation", "confirmed_not_sent", LATER);
  assert.equal(notSent.ok, true);
  if (!notSent.ok) return;
  assert.equal(notSent.run.persistent?.modelCallsUsed, 0);
  assert.equal(modelCallsUsedForRun(notSent.run), 0);

  const dispatched = reconcileFleetModelOperation(ws, persistent.id, "fleet:fixture-operation", "confirmed_dispatched_no_result", LATER);
  assert.equal(dispatched.ok, true);
  if (!dispatched.ok) return;
  assert.equal(dispatched.run.persistent?.modelCallsUsed, 1);
  assert.equal(modelCallsUsedForRun(dispatched.run), 1, "the checkpoint marker prevents double-counting the unresolved operation");
});

test("a late final dispatch receipt supersedes a not-sent result and consumes the persistent slot", async () => {
  const fixture = uncertainRun();
  const persistent = {
    ...fixture.run,
    persistent: {
      enabled: true as const,
      startedAt: NOW,
      deadlineAt: "2026-12-16T13:00:00.000Z",
      checkInMinutes: 15 as const,
      nextCheckInAt: "2026-12-16T12:15:00.000Z",
      maxModelCalls: 1,
      modelCallsUsed: 1,
      freeOnly: true as const,
      lastCheckpointAt: NOW,
    },
    modelOperation: { ...fixture.run.modelOperation!, budgetCounted: true },
  };
  const ws = { ...fixture.ws, runs: fixture.ws.runs.map(run => run.id === persistent.id ? persistent : run) };
  const initiallyNotSent = reconcileFleetModelOperation(
    ws,
    persistent.id,
    "fleet:fixture-operation",
    "confirmed_not_sent",
    LATER,
  );
  assert.equal(initiallyNotSent.ok, true);
  if (!initiallyNotSent.ok) return;
  assert.equal(initiallyNotSent.run.persistent?.modelCallsUsed, 0);
  assert.equal(modelCallsUsedForRun(initiallyNotSent.run), 0);

  const db = database(initiallyNotSent.workspace, {
    operationId: "fleet:fixture-operation",
    stage: "agent",
    outcome: "completed",
    dispatched: true,
  });
  const corrected = await reconcileFleetModelStep(db.sql, "owner-a", {
    runId: persistent.id,
    operationId: "fleet:fixture-operation",
    disposition: "confirmed_not_sent",
  }, "2026-12-16T12:06:00.000Z");
  assert.equal(corrected.ok, true);
  const saved = db.read().runs[0]!;
  assert.equal(saved.modelOperation?.state, "reconciled_dispatched");
  assert.equal(saved.modelOperation?.reconciliation?.disposition, "confirmed_dispatched_no_result");
  assert.equal(saved.state, "failed");
  assert.equal(saved.persistent?.modelCallsUsed, 1);
  assert.equal(modelCallsUsedForRun(saved), 1, "the late dispatch receipt consumes one persistent call slot");

  const tampered = {
    ...db.read(),
    runs: db.read().runs.map(run => run.id === persistent.id ? { ...run, state: "queued" as const } : run),
  };
  const retry = claimFleetModelStep(tampered, persistent.id, "fleet:must-not-replay", "2026-12-16T12:06:01.000Z");
  assert.equal(retry.ok, false);
  if (!retry.ok) assert.match(retry.error, /cannot be repeated/);
});

test("a final pre-dispatch receipt cannot reopen an already dispatched reconciliation", async () => {
  const fixture = uncertainRun();
  const initiallyDispatched = reconcileFleetModelOperation(
    fixture.ws,
    fixture.run.id,
    "fleet:fixture-operation",
    "confirmed_dispatched_no_result",
    LATER,
  );
  assert.equal(initiallyDispatched.ok, true);
  if (!initiallyDispatched.ok) return;
  const db = database(initiallyDispatched.workspace, {
    operationId: "fleet:fixture-operation",
    stage: "agent",
    outcome: "rejected_before_dispatch",
    dispatched: false,
  });
  const conflicting = await reconcileFleetModelStep(db.sql, "owner-a", {
    runId: fixture.run.id,
    operationId: "fleet:fixture-operation",
    disposition: "confirmed_dispatched_no_result",
  }, "2026-12-16T12:06:00.000Z");
  assert.equal(conflicting.ok, false);
  if (!conflicting.ok) assert.match(conflicting.error, /contradicts the already dispatched resolution/);
  assert.equal(db.read().runs[0]!.modelOperation?.state, "reconciled_dispatched");
  assert.equal(db.read().runs[0]!.state, "failed");
  assert.equal(modelCallsUsedForRun(db.read().runs[0]!), 1);
});

test("matching repeated owner reconciliation remains idempotent", async () => {
  const fixture = uncertainRun();
  const db = database(fixture.ws, {
    operationId: "fleet:fixture-operation",
    stage: "agent",
    outcome: "rejected_before_dispatch",
    dispatched: false,
  });
  const input = {
    runId: fixture.run.id,
    operationId: "fleet:fixture-operation",
    disposition: "confirmed_not_sent" as const,
  };
  const first = await reconcileFleetModelStep(db.sql, "owner-a", input, LATER);
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.runEvent?.runId, fixture.run.id);
  assert.equal(first.runEvent?.kind, "model_outcome_reconciled");
  assert.equal(first.runEvent?.detail, "fleet:fixture-operation · confirmed_not_sent");
  assert.equal(first.runEvent?.at, LATER);
  const newerEvents = Array.from({ length: 400 }, (_, index) => ({
    id: `later-model-event-${index}`, runId: `later-model-run-${index}`,
    at: new Date(Date.parse("2026-12-17T12:00:00.000Z") + index).toISOString(), kind: "tool_result", detail: "Later Fleet activity",
  }));
  const afterFirst = db.read();
  db.write({ ...afterFirst, runEvents: [...newerEvents, ...afterFirst.runEvents] });
  assert.equal(readFleet(db.read()).runEvents.some(event => event.id === first.runEvent!.id), false, "the bounded history fixture must evict the original event");
  const repeated = await reconcileFleetModelStep(db.sql, "owner-a", input, "2026-12-16T12:04:00.000Z");
  assert.equal(repeated.ok, true);
  if (repeated.ok) {
    assert.match(repeated.message, /already reconciled/);
    assert.deepEqual(repeated.runEvent, first.runEvent, "an idempotent response returns the original persisted event");
  }
  const restored = db.read();
  assert.equal(restored.runEvents.filter(event => event.id === first.runEvent!.id).length, 1, "the original model event is rehydrated exactly once");
  const repeatedAgain = await reconcileFleetModelStep(db.sql, "owner-a", input, "2026-12-16T12:05:00.000Z");
  assert.equal(repeatedAgain.ok, true);
  if (repeatedAgain.ok) assert.deepEqual(repeatedAgain.runEvent, first.runEvent);
  assert.deepEqual(db.read(), restored, "a second idempotent response neither duplicates nor rewrites the event");
});

test("concurrent conflicting owner dispositions linearize to one persisted reconciliation", async () => {
  const fixture = uncertainRun();
  const db = database(fixture.ws);
  const [notSent, dispatched] = await Promise.all([
    reconcileFleetModelStep(db.sql, "owner-a", {
      runId: fixture.run.id,
      operationId: "fleet:fixture-operation",
      disposition: "confirmed_not_sent",
    }, LATER),
    reconcileFleetModelStep(db.sql, "owner-a", {
      runId: fixture.run.id,
      operationId: "fleet:fixture-operation",
      disposition: "confirmed_dispatched_no_result",
    }, LATER),
  ]);
  assert.equal(Number(notSent.ok) + Number(dispatched.ok), 1);
  const acceptedDisposition = notSent.ok ? "confirmed_not_sent" : "confirmed_dispatched_no_result";
  const saved = db.read();
  const run = saved.runs.find(item => item.id === fixture.run.id)!;
  assert.equal(run.modelOperation?.reconciliation?.disposition, acceptedDisposition);
  assert.equal(run.modelOperation?.state, acceptedDisposition === "confirmed_not_sent" ? "reconciled_not_sent" : "reconciled_dispatched");
  assert.equal(run.state, acceptedDisposition === "confirmed_not_sent" ? "paused" : "failed");
  assert.equal(saved.runEvents.filter(event => event.runId === run.id && event.kind === "model_outcome_reconciled").length, 1);
});

test("concurrent matching owner dispositions are idempotent and persist one transition", async () => {
  const fixture = uncertainRun();
  const db = database(fixture.ws);
  const input = {
    runId: fixture.run.id,
    operationId: "fleet:fixture-operation",
    disposition: "confirmed_not_sent" as const,
  };
  const results = await Promise.all([
    reconcileFleetModelStep(db.sql, "owner-a", input, LATER),
    reconcileFleetModelStep(db.sql, "owner-a", input, LATER),
  ]);
  assert.equal(results.every(result => result.ok), true);
  const saved = db.read();
  const run = saved.runs.find(item => item.id === fixture.run.id)!;
  assert.equal(run.modelOperation?.reconciliation?.disposition, "confirmed_not_sent");
  assert.equal(run.modelOperation?.state, "reconciled_not_sent");
  assert.equal(run.state, "paused");
  assert.equal(saved.runEvents.filter(event => event.runId === run.id && event.kind === "model_outcome_reconciled").length, 1);
});

test("durable reconciliation reads provider receipts, blocks contradictions and persists an owner decision", async () => {
  const fixture = uncertainRun();
  const impossibleReceipt = { operationId: "fleet:fixture-operation", stage: "agent", outcome: "completed", dispatched: false };
  const malformedDb = database(fixture.ws, impossibleReceipt);
  const malformed = await reconcileFleetModelStep(malformedDb.sql, "owner-a", {
    runId: fixture.run.id, operationId: "fleet:fixture-operation", disposition: "confirmed_dispatched_no_result",
  }, LATER);
  assert.equal(malformed.ok, false);
  if (!malformed.ok) assert.match(malformed.error, /receipt is malformed/);
  assert.equal(malformedDb.read().runs[0]!.modelOperation?.state, "uncertain");

  const dispatchedReceipt = { operationId: "fleet:fixture-operation", stage: "agent", outcome: "completed", dispatched: true };
  const db = database(fixture.ws, dispatchedReceipt);
  const rejected = await reconcileFleetModelStep(db.sql, "owner-a", {
    runId: fixture.run.id, operationId: "fleet:fixture-operation", disposition: "confirmed_not_sent",
  }, LATER);
  assert.equal(rejected.ok, false);
  assert.equal(db.read().runs[0]!.modelOperation?.state, "uncertain");

  const accepted = await reconcileFleetModelStep(db.sql, "owner-a", {
    runId: fixture.run.id, operationId: "fleet:fixture-operation", disposition: "confirmed_dispatched_no_result",
  }, LATER);
  assert.equal(accepted.ok, true);
  assert.equal(db.read().runs[0]!.state, "failed");
  assert.equal(db.read().runs[0]!.modelOperation?.state, "reconciled_dispatched");
});
