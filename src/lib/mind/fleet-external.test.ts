import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sql } from "../db.ts";
import type { Workspace } from "./types.ts";
import { addCustomAgent, agentRunCapacity, approveRunAction, enqueueConfiguredRun, enqueueRun, fleetRunCapacity, FLEET_EXTERNAL_RECONCILIATION_DELAY_MS, hasUnresolvedRunOutcome, isFleetExternalReconciliationCandidate, MAX_ACTIVE_FLEET_RUNS, modelCallsUsedForRun, readFleet, reconcileFleetExternalOperation, resumeRun, tickFleet, type AgentRun } from "./fleet.ts";
import { emptyWorkspace } from "./workspace.ts";
import { reconcileExternalFleetOperationForUser, runExternalFleetStep, type ExternalFleetOutcome } from "./fleet-external.ts";
import { preserveServerRunAuthority } from "./store.ts";

const NOW = "2026-11-25T12:00:00.000Z";
function prepared(maxConcurrentRuns = 1) {
  const made = addCustomAgent(emptyWorkspace(), { name: "Fixture", tools: ["model"], instructions: "Read only", chatProvider: "gemini", maxConcurrentRuns }, NOW); assert.ok(made.ok);
  const queued = enqueueRun(made.ws, made.agent.id, "Analyze fixture", NOW); assert.ok(queued.ok);
  const pending = tickFleet(queued.ws, { now: NOW, workerId: "local" });
  return approveRunAction(pending, pending.runs[0]!.id, pending.runs[0]!.pendingApproval!.id, NOW);
}
function preparedGmail(maxConcurrentRuns = 1) {
  const made = addCustomAgent(emptyWorkspace(), { name: "Fixture Mail", tools: ["gmail_send"], instructions: "Send only the reviewed message.", maxConcurrentRuns }, NOW); assert.ok(made.ok);
  const queued = enqueueRun(made.ws, made.agent.id, "Send the reviewed fixture", NOW); assert.ok(queued.ok);
  const withInput = { ...queued.ws, runs: queued.ws.runs.map(run => run.id === queued.run.id ? {
    ...run, plan: run.plan.map((step, index) => index === 0 ? { ...step, input: { accountId: "owner@example.test", connectionVersion: NOW, recipients: ["recipient@example.test"], subject: "Fixture", body: "Synthetic message" } } : step),
  } : run) };
  const pending = tickFleet(withInput, { now: NOW, workerId: "local" });
  return approveRunAction(pending, queued.run.id, pending.runs.find(run => run.id === queued.run.id)!.pendingApproval!.id, NOW);
}
function withActiveLeases(input: Workspace, count: number) {
  let ws = input;
  const leaseUntil = new Date(Date.parse(NOW) + 60_000).toISOString();
  for (let index = 0; index < count; index += 1) {
    const added = addCustomAgent(ws, { name: `Occupied ${index}`, instructions: "Read projects only.", tools: ["list_projects"], maxConcurrentRuns: 1 }, NOW);
    if (!added.ok) throw new Error(added.error);
    const queued = enqueueRun(added.ws, added.agent.id, "List projects", NOW);
    if (!queued.ok) throw new Error(queued.error);
    ws = { ...queued.ws, runs: queued.ws.runs.map(run => run.id === queued.run.id ? {
      ...run, state: "running" as const, workerId: `occupier-${index}`, leaseUntil,
    } : run) };
  }
  return ws;
}
function database(ws: Workspace) {
  const rows = new Map<string, string>([["owner-a", JSON.stringify(ws)]]);
  const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join(" ");
    const owner = String(values[0]);
    if (text.includes("select payload")) return rows.has(owner) ? [{ payload: rows.get(owner) }] : [];
    if (text.includes("insert into mind_snapshot")) {
      if (values.length > 1) rows.set(owner, String(values[1]));
      else if (!rows.has(owner)) rows.set(owner, "{}");
    }
    return [];
  }) as Sql;
  sql.query = async () => [];
  let last = Promise.resolve();
  sql.transaction = async fn => {
    const previous = last; let release!: () => void;
    last = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try { return await fn(sql); } finally { release(); }
  };
  return { sql, rows, read: () => JSON.parse(rows.get("owner-a")!) as Workspace, write: (next: Workspace) => rows.set("owner-a", JSON.stringify(next)) };
}
function input(ws: Workspace) { return { runId: ws.runs[0]!.id, approvalId: ws.runs[0]!.pendingApproval!.id }; }
const success = { ok: true as const, text: "Fixture response", provider: "gemini", model: "fixture-model" };

test("connected dispatch commits the claim before calling the adapter, then persists its receipt", async () => {
  const ws = prepared(); const db = database(ws); let called = 0;
  const result = await runExternalFleetStep(db.sql, "owner-a", input(ws), {
    now: () => NOW, stop: async () => "off", execute: async request => {
      called++;
      assert.equal(request.provider, "gemini");
      assert.equal(db.read().runs[0]!.externalOperation!.state, "dispatching");
      assert.equal(db.read().runs[0]!.pendingApproval, undefined);
      return success;
    },
  });
  assert.equal(called, 1); assert.equal(result.ok, true);
  assert.equal(db.read().runs[0]!.step, 1);
  assert.equal(db.read().runs[0]!.externalOperation!.state, "succeeded");
  assert.equal(db.read().runs[0]!.stepResults![0]!.receipt!.provider, "gemini");
});

test("concurrent durable external claims serialize the eighth slot and refuse a ninth dispatch", async () => {
  const first = prepared();
  const second = prepared();
  const firstRun = first.runs[0]!;
  const secondRun = second.runs[0]!;
  const combined = {
    ...first,
    agents: [...first.agents, ...second.agents],
    runs: [...first.runs, ...second.runs],
    runEvents: [...first.runEvents, ...second.runEvents],
  };
  const workspace = withActiveLeases(combined, MAX_ACTIVE_FLEET_RUNS - 1);
  const db = database(workspace);
  let releaseFirst!: () => void;
  let markFirstEntered!: () => void;
  const waitingForRelease = new Promise<void>(resolve => { releaseFirst = resolve; });
  const firstEntered = new Promise<void>(resolve => { markFirstEntered = resolve; });
  let firstDispatches = 0, secondDispatches = 0;
  const firstClaim = runExternalFleetStep(db.sql, "owner-a", {
    runId: firstRun.id, approvalId: firstRun.pendingApproval!.id,
  }, {
    now: () => NOW, stop: async () => "off", execute: async () => {
      firstDispatches++;
      markFirstEntered();
      await waitingForRelease;
      return success;
    },
  });
  await firstEntered;
  assert.deepEqual(fleetRunCapacity(db.read(), NOW), { available: false, active: 8, limit: 8 });

  const ninth = await runExternalFleetStep(db.sql, "owner-a", {
    runId: secondRun.id, approvalId: secondRun.pendingApproval!.id,
  }, {
    now: () => NOW, stop: async () => "off", execute: async () => { secondDispatches++; return success; },
  });
  assert.equal(ninth.ok, false);
  assert.match(ninth.error ?? "", /Workspace active-run limit reached \(8\/8\)/);
  assert.equal(firstDispatches, 1);
  assert.equal(secondDispatches, 0);
  releaseFirst();
  const eighth = await firstClaim;
  assert.equal(eighth.ok, true);
});

test("invalid successful Gmail receipts and unspecified failures stay unresolved and are not replayed", async () => {
  const cases: Array<{ label: string; outcome: ExternalFleetOutcome }> = [
    { label: "wrong selected account", outcome: { ok: true, accountId: "other@example.test", operationId: "provider-id", text: "Accepted" } },
    { label: "missing operation receipt", outcome: { ok: true, accountId: "owner@example.test", operationId: "", text: "Accepted" } },
    { label: "wrong successful receipt type", outcome: { ok: true, provider: "gemini", model: "fixture-model", text: "Not a Gmail receipt" } },
    { label: "unspecified failure disposition", outcome: { ok: false, error: "The adapter did not say whether dispatch occurred." } },
  ];
  for (const item of cases) {
    const ws = preparedGmail(); const db = database(ws); let calls = 0;
    const deps = { now: () => NOW, stop: async () => "off" as const, execute: async () => { calls++; return item.outcome; } };
    const first = await runExternalFleetStep(db.sql, "owner-a", input(ws), deps);
    assert.equal(first.ok, false, item.label);
    assert.equal(first.run!.externalOperation!.state, "unknown", item.label);
    assert.equal(hasUnresolvedRunOutcome(first.run!), true, item.label);
    await runExternalFleetStep(db.sql, "owner-a", input(ws), deps);
    assert.equal(calls, 1, item.label);
  }
});

test("durable model success with wrong provider or missing receipt is unresolved", async () => {
  const cases: ExternalFleetOutcome[] = [
    { ok: true, provider: "openai", model: "fixture-model", text: "A provider answered" },
    { ok: true, provider: "gemini", model: "", text: "A model identifier is missing" },
  ];
  for (const outcome of cases) {
    const ws = prepared(); const db = database(ws);
    const result = await runExternalFleetStep(db.sql, "owner-a", input(ws), { now: () => NOW, stop: async () => "off", execute: async () => outcome });
    assert.equal(result.ok, false);
    assert.equal(result.run!.externalOperation!.state, "unknown");
    assert.equal(hasUnresolvedRunOutcome(result.run!), true);
  }
});

test("explicit external rejection remains a known failed operation", async () => {
  const ws = preparedGmail(); const db = database(ws);
  const result = await runExternalFleetStep(db.sql, "owner-a", input(ws), {
    now: () => NOW, stop: async () => "off", execute: async () => ({ ok: false, error: "Gmail rejected the request.", outcome: "rejected" }),
  });
  assert.equal(result.run!.externalOperation!.state, "failed");
  assert.equal(hasUnresolvedRunOutcome(result.run!), false);
});

test("a settled prior model receipt does not hide reconciliation for the current Gmail operation", () => {
  const made = addCustomAgent(emptyWorkspace(), {
    name: "Fixture Mail and Model", tools: ["model", "gmail_send"], instructions: "Draft and send only the reviewed message.", chatProvider: "gemini",
  }, NOW); assert.ok(made.ok);
  const queued = enqueueConfiguredRun(made.ws, made.agent.id, "Draft a reply and send an email", {
    gmail_send: { accountId: "owner@example.test", connectionVersion: NOW, recipients: ["recipient@example.test"], subject: "Fixture", body: "Synthetic message" },
  }, NOW); assert.ok(queued.ok);
  assert.deepEqual(queued.run.plan.map(step => step.tool), ["model", "gmail_send"]);
  const priorText = "Synthetic model reply";
  const currentStep = queued.run.plan[1]!;
  const run: AgentRun = {
    ...queued.run, step: 1, state: "failed",
    stepResults: [{ id: `${queued.run.id}:${queued.run.plan[0]!.id}`, stepId: queued.run.plan[0]!.id, tool: "model", at: NOW,
      status: "success", text: priorText, output: priorText, originalLength: priorText.length, truncated: false, sources: [],
      receipt: { provider: "gemini", model: "fixture-model" } }],
    modelOperation: { id: "model:previous", state: "completed", provider: "gemini", model: "fixture-model" },
    externalOperation: { id: "external:gmail-current", stepId: currentStep.id, state: "unknown", startedAt: NOW },
  };
  assert.equal(isFleetExternalReconciliationCandidate(run), true);
  const workspace = { ...queued.ws, runs: queued.ws.runs.map(item => item.id === run.id ? run : item) };
  const reconciled = reconcileFleetExternalOperation(workspace, run.id, run.externalOperation!.id, "confirmed_not_sent", "2026-11-25T12:03:00.000Z");
  assert.equal(reconciled.ok, true, "the owner route permits a settled model receipt from the prior step");
  if (reconciled.ok) assert.equal(hasUnresolvedRunOutcome(reconciled.run), false);

  assert.equal(isFleetExternalReconciliationCandidate({ ...run, modelOperation: { ...run.modelOperation!, state: "uncertain" } }), false);
  assert.equal(isFleetExternalReconciliationCandidate({ ...run, step: 0, stepResults: [], externalOperation: { ...run.externalOperation!, stepId: queued.run.plan[0]!.id } }), false);
  assert.equal(isFleetExternalReconciliationCandidate({ ...run, externalOperation: { ...run.externalOperation!, stepId: "stale-step" } }), false);
  assert.equal(isFleetExternalReconciliationCandidate({ ...run, externalOperation: { ...run.externalOperation!, state: "reconciled_not_sent" } }), false);
  assert.equal(isFleetExternalReconciliationCandidate({ ...run, externalOperation: { ...run.externalOperation!, id: "" } }), false);
  assert.equal(isFleetExternalReconciliationCandidate({ ...run, externalOperation: { ...run.externalOperation!, id: "x".repeat(201) } }), false);
});

test("a local unknown adapter outcome blocks a later durable external claim through agent capacity", async () => {
  const ws = prepared(1); const original = ws.runs[0]!;
  const uncertain = tickFleet(ws, { now: NOW, workerId: "local-adapter", model: () => { throw Error("response lost"); } });
  assert.equal(uncertain.runs[0]!.externalOperation?.state, "unknown");
  const second = enqueueRun(uncertain, original.agentId, "Analyze a second fixture", NOW);
  assert.ok(second.ok);
  if (!second.ok) return;
  const requested = tickFleet({ ...second.ws, runs: [second.run] }, { now: NOW, workerId: "review-second" }).runs[0]!;
  const withRequest = { ...second.ws, runs: second.ws.runs.map(run => run.id === requested.id ? requested : run) };
  const approved = approveRunAction(withRequest, requested.id, requested.pendingApproval!.id, NOW);
  const db = database(approved); let calls = 0;
  const result = await runExternalFleetStep(db.sql, "owner-a", { runId: requested.id, approvalId: requested.pendingApproval!.id }, {
    now: () => NOW, stop: async () => "off", execute: async () => { calls++; return success; },
  });
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /concurrent-run limit/);
  assert.equal(calls, 0);
  assert.equal(db.read().runs.find(run => run.id === original.id)!.externalOperation?.state, "unknown");
  assert.equal(db.read().runs.find(run => run.id === requested.id)!.pendingApproval?.state, "granted");
});

test("an unknown stop outcome blocks a durable external dispatch without a replacement claim", async () => {
  const ws = prepared();
  const run = ws.runs[0]!;
  ws.runs[0] = { ...run, stopDispatchOutcome: "outcome_unknown" };
  const db = database(ws);
  let calls = 0;
  const result = await runExternalFleetStep(db.sql, "owner-a", input(ws), {
    now: () => NOW,
    stop: async () => "off",
    execute: async () => { calls++; return success; },
  });
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /unresolved/);
  assert.equal(calls, 0);
  assert.equal(db.read().runs[0]!.state, "queued");
  assert.equal(db.read().runs[0]!.externalOperation, undefined);
});

test("an unresolved model claim blocks a durable external replacement", async () => {
  const ws = prepared();
  ws.runs[0] = { ...ws.runs[0]!, modelOperation: { id: "model-uncertain", state: "uncertain", provider: "gemini" } };
  const db = database(ws);
  let calls = 0;
  const result = await runExternalFleetStep(db.sql, "owner-a", input(ws), {
    now: () => NOW,
    stop: async () => "off",
    execute: async () => { calls++; return success; },
  });
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /unresolved/);
  assert.equal(calls, 0);
  assert.equal(db.read().runs[0]!.externalOperation, undefined);
});

test("a live lease on the same run does not consume a second slot for its external step", async () => {
  const ws = prepared();
  const run = ws.runs[0]!;
  ws.runs[0] = { ...run, state: "running", workerId: "reviewed-worker", leaseUntil: "2026-11-25T12:01:00.000Z" };
  const db = database(ws);
  let calls = 0;
  const result = await runExternalFleetStep(db.sql, "owner-a", input(ws), {
    now: () => NOW,
    stop: async () => "off",
    execute: async () => { calls++; return success; },
  });
  assert.equal(result.ok, true);
  assert.equal(calls, 1);
});

test("two simultaneous deliveries dispatch exactly once", async () => {
  const ws = prepared(); const db = database(ws); let called = 0;
  const deps = { now: () => NOW, stop: async () => "off" as const, execute: async () => { called++; return success; } };
  const results = await Promise.all([runExternalFleetStep(db.sql, "owner-a", input(ws), deps), runExternalFleetStep(db.sql, "owner-a", input(ws), deps)]);
  assert.equal(called, 1); assert.equal(results.filter(result => result.ok).length, 1);
});

test("distinct runs for one agent cannot overlap external dispatches beyond its configured cap", async () => {
  const ws = prepared();
  const firstRun = ws.runs[0]!;
  const secondQueued = enqueueRun(ws, firstRun.agentId, "Analyze a second fixture", NOW);
  assert.ok(secondQueued.ok);
  if (!secondQueued.ok) return;
  // Generate the second exact review without stepping the already-approved first run.
  const secondReviewed = tickFleet({ ...secondQueued.ws, runs: [secondQueued.run] }, { now: NOW, workerId: "review-second" }).runs[0]!;
  assert.equal(secondReviewed.state, "waiting_approval");
  const combined = { ...secondQueued.ws, runs: secondQueued.ws.runs.map(run => run.id === secondReviewed.id ? secondReviewed : run) };
  const bothApproved = approveRunAction(combined, secondReviewed.id, secondReviewed.pendingApproval!.id, NOW);
  const secondRun = bothApproved.runs.find(run => run.id === secondReviewed.id)!;
  const db = database(bothApproved);
  let release!: () => void;
  let started!: () => void;
  const startedPromise = new Promise<void>(resolve => { started = resolve; });
  const blockedPromise = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  const firstDispatch = runExternalFleetStep(db.sql, "owner-a", { runId: firstRun.id, approvalId: firstRun.pendingApproval!.id }, {
    now: () => NOW,
    stop: async () => "off",
    execute: async () => { calls++; started(); await blockedPromise; return success; },
  });
  await startedPromise;
  const secondDispatch = await runExternalFleetStep(db.sql, "owner-a", { runId: secondRun.id, approvalId: secondRun.pendingApproval!.id }, {
    now: () => NOW,
    stop: async () => "off",
    execute: async () => { calls++; return success; },
  });
  assert.equal(secondDispatch.ok, false);
  assert.match(secondDispatch.error ?? "", /concurrent-run limit/);
  assert.equal(calls, 1);
  release();
  assert.equal((await firstDispatch).ok, true);
});

test("durable external claims admit each configured cap above one", { timeout: 10_000 }, async () => {
  for (const limit of [2, 3, 4]) {
    const base = prepared(limit);
    const firstRun = base.runs[0]!;
    let staged = base;
    const extraIds: string[] = [];
    for (let index = 0; index < limit; index++) {
      const queued = enqueueRun(staged, firstRun.agentId, `Analyze fixture ${index + 2}`, NOW);
      if (!queued.ok) throw new Error(queued.error);
      staged = queued.ws;
      extraIds.push(queued.run.id);
    }

    const reviewable = new Map<string, AgentRun>();
    for (const id of extraIds) {
      const run = staged.runs.find(item => item.id === id)!;
      const reviewed = tickFleet({ ...staged, runs: [run] }, { now: NOW, workerId: `review-${run.id}` }).runs[0]!;
      assert.equal(reviewed.state, "waiting_approval");
      assert.equal(reviewed.pendingApproval?.state, "requested");
      reviewable.set(id, reviewed);
    }
    let approved = { ...staged, runs: staged.runs.map(run => reviewable.get(run.id) ?? run) };
    for (const id of extraIds) {
      const run = approved.runs.find(item => item.id === id)!;
      approved = approveRunAction(approved, id, run.pendingApproval!.id, NOW);
      assert.equal(approved.runs.find(item => item.id === id)?.pendingApproval?.state, "granted");
    }
    const extraRuns = extraIds.map(id => approved.runs.find(run => run.id === id)!);
    const activeRuns = [firstRun, ...extraRuns.slice(0, limit - 1)];
    const blockedRun = extraRuns[limit - 1]!;
    const db = database(approved);

    let calls = 0;
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const started = Array.from({ length: limit }, () => {
      let resolve!: () => void;
      const promise = new Promise<void>(done => { resolve = done; });
      return { promise, resolve };
    });
    const execute = async () => {
      const index = calls++;
      started[index]?.resolve();
      await hold;
      return success;
    };
    const dispatches: Array<ReturnType<typeof runExternalFleetStep>> = [];
    for (const [index, run] of activeRuns.entries()) {
      dispatches.push(runExternalFleetStep(db.sql, "owner-a", { runId: run.id, approvalId: run.pendingApproval!.id }, {
        now: () => NOW, stop: async () => "off", execute,
      }));
      await started[index]!.promise;
    }

    let blockedCalls = 0;
    const blocked = await runExternalFleetStep(db.sql, "owner-a", { runId: blockedRun.id, approvalId: blockedRun.pendingApproval!.id }, {
      now: () => NOW, stop: async () => "off", execute: async () => { blockedCalls++; return success; },
    });
    release();
    const outcomes = await Promise.all(dispatches);
    assert.equal(blocked.ok, false, `cap ${limit}`);
    assert.match(blocked.error ?? "", /concurrent-run limit/);
    assert.equal(calls, limit);
    assert.equal(blockedCalls, 0);
    assert.ok(outcomes.every(result => result.ok), `active claims succeeded at cap ${limit}`);
    for (const run of activeRuns) {
      const settled = db.read().runs.find(item => item.id === run.id)!;
      assert.equal(settled.step, 1, `step advanced for ${run.id}`);
      assert.equal(settled.externalOperation?.state, "succeeded", `receipt retained for ${run.id}`);
    }
    const stillQueued = db.read().runs.find(run => run.id === blockedRun.id)!;
    assert.equal(stillQueued.state, "queued");
    assert.equal(stillQueued.pendingApproval?.id, blockedRun.pendingApproval!.id);

    const afterSlotFrees = await runExternalFleetStep(db.sql, "owner-a", { runId: blockedRun.id, approvalId: blockedRun.pendingApproval!.id }, {
      now: () => NOW, stop: async () => "off", execute: async () => { calls++; return success; },
    });
    assert.equal(afterSlotFrees.ok, true);
    assert.equal(calls, limit + 1);
    assert.equal(db.read().runs.find(run => run.id === blockedRun.id)?.externalOperation?.state, "succeeded");
  }
});

test("another signed-in owner cannot execute this owner's saved authorization", async () => {
  const ws = prepared(); const db = database(ws);
  const result = await runExternalFleetStep(db.sql, "owner-b", input(ws), { now: () => NOW, stop: async () => "off", execute: async () => { throw Error("cross-owner dispatch"); } });
  assert.equal(result.ok, false);
  assert.equal(db.read().runs[0]!.externalOperation, undefined);
});

test("an unknown external outcome is retained and never replayed on another delivery or worker tick", async () => {
  const ws = prepared(); const db = database(ws); let called = 0;
  const deps = { now: () => NOW, stop: async () => "off" as const, execute: async () => { called++; throw Error("network response lost"); } };
  const first = await runExternalFleetStep(db.sql, "owner-a", input(ws), deps);
  assert.equal(first.ok, false); assert.equal(first.run!.externalOperation!.state, "unknown");
  await runExternalFleetStep(db.sql, "owner-a", input(ws), deps);
  tickFleet(db.read(), { now: "2026-11-26T12:00:00.000Z", workerId: "new-worker", model: () => { called++; return success; } });
  assert.equal(called, 1);
});

test("an initial stop-check exception refuses dispatch without creating a claim", async () => {
  const ws = prepared(); const db = database(ws); let called = 0;
  const result = await runExternalFleetStep(db.sql, "owner-a", input(ws), {
    now: () => NOW,
    stop: async () => { throw new Error("Synthetic stop read failure"); },
    execute: async () => { called++; return success; },
  });
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /emergency stop|could not be verified/i);
  assert.equal(called, 0);
  assert.equal(JSON.stringify(db.read()), JSON.stringify(ws), "a failed initial stop check must not mutate the owner snapshot");
});

test("a final stop-check exception settles the durable claim as known not-sent", async () => {
  const ws = prepared(); const db = database(ws); let checks = 0; let called = 0;
  const result = await runExternalFleetStep(db.sql, "owner-a", input(ws), {
    now: () => NOW,
    stop: async () => {
      if (++checks === 1) return "off";
      throw new Error("Synthetic stop read failure");
    },
    execute: async () => { called++; return success; },
  });
  assert.equal(checks, 2);
  assert.equal(called, 0);
  assert.equal(result.ok, false);
  assert.equal(result.run?.state, "canceled");
  assert.equal(result.run?.externalOperation?.state, "not_sent");
  assert.equal(result.run?.stopDispatchOutcome, "not_dispatched");
  assert.equal(result.run ? hasUnresolvedRunOutcome(result.run) : true, false);
  assert.equal(agentRunCapacity(db.read(), ws.runs[0]!.agentId, NOW).active, 0, "the known no-dispatch outcome releases the active-run slot");
  assert.equal(db.read().runs[0]!.externalOperation?.state, "not_sent");
  assert.equal(db.read().runs[0]!.pendingApproval, undefined, "the one-use authorization remains consumed by the durable claim");
});

test("a non-off final stop state prevents dispatch and settles the claim as not-sent", async () => {
  for (const finalState of ["on", "unknown"] as const) {
    const ws = prepared(); const db = database(ws); let checks = 0; let called = 0;
    const result = await runExternalFleetStep(db.sql, "owner-a", input(ws), {
      now: () => NOW,
      stop: async () => ++checks === 1 ? "off" : finalState,
      execute: async () => { called++; return success; },
    });
    assert.equal(called, 0, finalState);
    assert.equal(result.ok, false, finalState);
    assert.equal(db.read().runs[0]!.state, "canceled", finalState);
    assert.equal(db.read().runs[0]!.externalOperation?.state, "not_sent", finalState);
    assert.equal(hasUnresolvedRunOutcome(db.read().runs[0]!), false, finalState);
  }
});

test("an unknown initial stop read refuses without creating a durable claim", async () => {
  const ws = prepared(); const db = database(ws); let called = 0;
  const result = await runExternalFleetStep(db.sql, "owner-a", input(ws), {
    now: () => NOW,
    stop: async () => "unknown",
    execute: async () => { called++; return success; },
  });
  assert.equal(result.ok, false);
  assert.equal(called, 0);
  assert.equal(db.read().runs[0]!.externalOperation, undefined);
  assert.equal(JSON.stringify(db.read()), JSON.stringify(ws));
});

test("cancellation after dispatch remains canceled while preserving the confirmed external receipt", async () => {
  const ws = prepared(); const db = database(ws);
  const result = await runExternalFleetStep(db.sql, "owner-a", input(ws), { now: () => NOW, stop: async () => "off", execute: async () => {
    const next = db.read(); next.runs[0]!.state = "canceled"; db.write(next); return success;
  } });
  assert.equal(result.run!.state, "canceled");
  assert.equal(result.run!.externalOperation!.state, "succeeded");
  assert.equal(result.run!.stepResults![0]!.text, "Fixture response");
});

test("stale or changed grant fails before any adapter dispatch", async () => {
  const ws = prepared(); ws.runs[0]!.goal = "Changed destination"; const db = database(ws); let called = 0;
  const result = await runExternalFleetStep(db.sql, "owner-a", input(ws), { now: () => NOW, stop: async () => "off", execute: async () => { called++; return success; } });
  assert.equal(result.ok, false); assert.equal(called, 0); assert.equal(result.run!.state, "waiting_approval");
});

test("snapshot saves cannot rewind dispatch authority or erase an unknown outcome", async () => {
  const ws = prepared(); const db = database(ws);
  const old = ws.runs[0]!;
  await runExternalFleetStep(db.sql, "owner-a", input(ws), { now: () => NOW, stop: async () => "off", execute: async () => { throw Error("unknown"); } });
  const saved = db.read().runs;
  const merged = preserveServerRunAuthority(saved, [old]);
  assert.equal(merged[0]!.externalOperation!.state, "unknown");
  assert.equal(merged[0]!.pendingApproval, undefined);
  assert.equal(merged[0]!.state, "failed");
  assert.equal(preserveServerRunAuthority(saved, []).length, 1);
});

test("a succeeded operation permits subsequent local progress while protecting its provider evidence", async () => {
  const ws = prepared(); const db = database(ws);
  const outcome = await runExternalFleetStep(db.sql, "owner-a", input(ws), { now: () => NOW, stop: async () => "off", execute: async () => success });
  const saved = db.read().runs;
  const completed = tickFleet(db.read(), { now: NOW, workerId: "local" }).runs;
  const merged = preserveServerRunAuthority(saved, completed);
  assert.equal(merged[0]!.state, "completed");
  assert.equal(merged[0]!.step, outcome.run!.step);
  assert.equal(merged[0]!.stepResults![0]!.text, "Fixture response");
  completed[0]!.stepResults![0]!.text = "Forged provider text";
  assert.equal(preserveServerRunAuthority(saved, completed)[0]!.stepResults![0]!.text, "Fixture response");
});

test("a normal pending request can be granted by the owner and a consumed ID cannot be revived", () => {
  const ws = prepared(); const granted = ws.runs[0]!;
  const pending = { ...granted, state: "waiting_approval" as const, pendingApproval: { ...granted.pendingApproval!, state: "requested" as const } };
  assert.equal(preserveServerRunAuthority([pending], [granted])[0]!.pendingApproval!.state, "granted");
  const consumed = { ...granted, pendingApproval: undefined, approvalHistory: [{ ...granted.pendingApproval!, state: "consumed" as const }] };
  assert.equal(preserveServerRunAuthority([consumed], [granted])[0]!.pendingApproval, undefined);
});

test("known pre-dispatch budget refusal pauses, then explicit resume requests a fresh tool grant for the same step", async () => {
  const { resumeRun }=await import("./fleet.ts");
  const ws=prepared();const db=database(ws);const oldApproval=ws.runs[0]!.pendingApproval!.id;
  const blocked=await runExternalFleetStep(db.sql,"owner-a",input(ws),{now:()=>NOW,stop:async()=>"off",execute:async()=>({ok:false,error:"Review this exact request ceiling in Usage & budgets.",outcome:"not_sent"})});
  assert.equal(blocked.ok,false);assert.equal(blocked.run!.state,"paused");assert.equal(blocked.run!.externalOperation!.state,"not_sent");assert.equal(blocked.run!.pendingApproval,undefined);
  const resumed=resumeRun(db.read(),ws.runs[0]!.id);resumed.runs=preserveServerRunAuthority(db.read().runs,resumed.runs);assert.equal(resumed.runs[0]!.state,"queued");
  const pending=tickFleet(resumed,{now:"2026-11-25T12:01:00.000Z",workerId:"local"});assert.equal(pending.runs[0]!.state,"waiting_approval");assert.notEqual(pending.runs[0]!.pendingApproval!.id,oldApproval);
  const authorized=approveRunAction(pending,pending.runs[0]!.id,pending.runs[0]!.pendingApproval!.id,"2026-11-25T12:01:00.000Z");authorized.runs=preserveServerRunAuthority(db.read().runs,authorized.runs);assert.equal(authorized.runs[0]!.pendingApproval!.state,"granted");db.write(authorized);
  let calls=0;const executed=await runExternalFleetStep(db.sql,"owner-a",input(authorized),{now:()=>"2026-11-25T12:01:00.000Z",stop:async()=>"off",execute:async request=>{calls++;assert.equal(request.runId,ws.runs[0]!.id);assert.equal(request.stepId,ws.runs[0]!.plan[0]!.id);return success;}});
  assert.equal(executed.ok,true);assert.equal(calls,1);assert.equal(executed.run!.externalOperation!.state,"succeeded");
});

test("a known unsent receipt still cannot be advanced, declared complete or resumed after cancellation by a snapshot",async()=>{
  const ws=prepared();const db=database(ws);
  await runExternalFleetStep(db.sql,"owner-a",input(ws),{now:()=>NOW,stop:async()=>"off",execute:async()=>({ok:false,error:"Before dispatch refusal",outcome:"not_sent"})});
  const saved=db.read().runs;const forged={...saved[0]!,state:"completed" as const,step:1};
  assert.equal(preserveServerRunAuthority(saved,[forged])[0]!.state,"paused");assert.equal(preserveServerRunAuthority(saved,[forged])[0]!.step,0);
  const canceled={...saved[0]!,state:"canceled" as const};assert.equal(preserveServerRunAuthority([canceled],[{...forged,state:"queued",step:0}])[0]!.state,"canceled");
});

test("an unsent attempt with a closed reservation requires a new run rather than reusing its operation ID",async()=>{
  const ws=prepared();const db=database(ws);const result=await runExternalFleetStep(db.sql,"owner-a",input(ws),{now:()=>NOW,stop:async()=>"off",execute:async()=>({ok:false,error:"Reservation closed; queue a new run.",outcome:"not_sent",retryable:false})});
  assert.equal(result.run!.state,"failed");assert.equal(result.run!.externalOperation!.state,"not_sent");
  const forged={...result.run!,state:"queued" as const};assert.equal(preserveServerRunAuthority(db.read().runs,[forged])[0]!.state,"failed");
});

test("owner reconciliation of unknown not-sent mail pauses, records evidence, then requires fresh approval", async () => {
  const ws = preparedGmail(); const db = database(ws); const oldApproval = ws.runs[0]!.pendingApproval!.id;
  let dispatches = 0;
  const uncertain = await runExternalFleetStep(db.sql, "owner-a", input(ws), {
    now: () => NOW, id: () => "external:fixture-operation", stop: async () => "off",
    execute: async () => { dispatches++; throw Error("response lost"); },
  });
  assert.equal(uncertain.run!.externalOperation!.state, "unknown");
  const resolved = await reconcileExternalFleetOperationForUser(db.sql, "owner-a", {
    runId: ws.runs[0]!.id, operationId: "external:fixture-operation", disposition: "confirmed_not_sent",
  }, "2026-11-25T12:01:00.000Z");
  assert.equal(resolved.ok, true);
  if (!resolved.ok) return;
  assert.equal(resolved.run.state, "paused");
  assert.equal(resolved.run.externalOperation?.state, "reconciled_not_sent");
  assert.deepEqual(resolved.run.externalOperation?.reconciliation, { disposition: "confirmed_not_sent", at: "2026-11-25T12:01:00.000Z" });
  assert.equal(resolved.run.stopDispatchOutcome, "not_dispatched");
  assert.equal(hasUnresolvedRunOutcome(resolved.run), false);
  assert.equal(readFleet(db.read()).runs[0]?.externalOperation?.state, "reconciled_not_sent");

  const forged = preserveServerRunAuthority(db.read().runs, [{ ...resolved.run, state: "completed", step: 1 } as AgentRun])[0]!;
  assert.equal(forged.state, "paused"); assert.equal(forged.step, 0);
  const resumed = resumeRun(db.read(), resolved.run.id, "2026-11-25T12:02:00.000Z");
  resumed.runs = preserveServerRunAuthority(db.read().runs, resumed.runs);
  const freshReview = tickFleet(resumed, { now: "2026-11-25T12:02:00.000Z", workerId: "fresh-review" });
  assert.equal(freshReview.runs[0]!.state, "waiting_approval");
  assert.notEqual(freshReview.runs[0]!.pendingApproval!.id, oldApproval);
  assert.equal(dispatches, 1, "reconciliation itself never dispatches or retries");
});

test("another owner cannot reconcile an external operation saved in a different owner workspace", async () => {
  const ws = preparedGmail(); const db = database(ws);
  const uncertain = await runExternalFleetStep(db.sql, "owner-a", input(ws), {
    now: () => NOW, id: () => "external:owner-bound", stop: async () => "off",
    execute: async () => { throw Error("response lost"); },
  });
  assert.equal(uncertain.run!.externalOperation?.state, "unknown");
  const denied = await reconcileExternalFleetOperationForUser(db.sql, "owner-b", {
    runId: ws.runs[0]!.id, operationId: "external:owner-bound", disposition: "confirmed_not_sent",
  }, "2026-11-25T12:01:00.000Z");
  assert.equal(denied.ok, false);
  if (!denied.ok) assert.match(denied.error, /not saved for the signed-in owner/);
  assert.equal(db.read().runs[0]!.externalOperation?.state, "unknown");
});

test("external reconciliation refuses an operation whose exact step already has a saved result", () => {
  const ws = preparedGmail(); const run = ws.runs[0]!; const step = run.plan[0]!;
  const result = reconcileFleetExternalOperation({ ...ws, runs: [{
    ...run, state: "paused", pendingApproval: undefined, stepResults: [{
      id: `${run.id}:${step.id}`, stepId: step.id, tool: step.tool, at: NOW,
      status: "success", text: "Provider result already exists", output: "Provider result already exists",
      originalLength: 28, truncated: false, sources: [],
      receipt: { accountId: "owner@example.test", operationId: "gmail-operation" },
    }], externalOperation: { id: "external:with-result", stepId: step.id, state: "unknown", startedAt: NOW },
  }] }, run.id, "external:with-result", "confirmed_not_sent", "2026-11-25T12:01:00.000Z");
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /current unrecorded plan step/);
});

test("confirmed dispatched external outcome closes without retry and cannot be reopened by snapshots", async () => {
  const ws = prepared(); let calls = 0;
  const uncertain = tickFleet(ws, { now: NOW, workerId: "local-adapter", model: () => { calls++; throw Error("response lost"); } });
  const db = database(uncertain); const run = uncertain.runs[0]!;
  assert.equal(run.externalOperation?.state, "unknown");
  assert.equal(modelCallsUsedForRun(run), 1);
  const resolved = await reconcileExternalFleetOperationForUser(db.sql, "owner-a", {
    runId: run.id, operationId: run.externalOperation!.id, disposition: "confirmed_dispatched_no_result",
  }, "2026-11-25T12:01:00.000Z");
  assert.equal(resolved.ok, true);
  if (!resolved.ok) return;
  assert.equal(resolved.run.state, "failed");
  assert.equal(resolved.run.externalOperation?.state, "reconciled_dispatched");
  assert.equal(resolved.runEvent?.runId, run.id);
  assert.equal(resolved.runEvent?.kind, "external_operation_reconciled");
  assert.equal(resolved.runEvent?.detail, `${run.externalOperation!.id} · confirmed_dispatched_no_result`);
  assert.equal(resolved.runEvent?.at, resolved.run.externalOperation?.reconciliation?.at);
  assert.equal(resolved.run.stopDispatchOutcome, undefined);
  assert.equal(hasUnresolvedRunOutcome(resolved.run), false);
  assert.equal(agentRunCapacity(db.read(), run.agentId, NOW).active, 0, "a closed failed run no longer occupies an active-run slot");

  const forged = preserveServerRunAuthority(db.read().runs, [{ ...resolved.run, state: "queued" } as AgentRun])[0]!;
  assert.equal(forged.state, "failed", "client snapshots cannot reopen a confirmed-dispatched operation");
  const noRetry = tickFleet(db.read(), { now: "2026-11-25T12:02:00.000Z", workerId: "later" });
  assert.equal(noRetry.runs[0]!.state, "failed");
  assert.equal(calls, 1, "the only model invocation was the original fixture dispatch");
  const newerEvents = Array.from({ length: 400 }, (_, index) => ({
    id: `later-fleet-event-${index}`, runId: `later-run-${index}`,
    at: new Date(Date.parse("2026-11-26T12:00:00.000Z") + index).toISOString(), kind: "tool_result", detail: "Later Fleet activity",
  }));
  const beforeAging = db.read();
  db.write({ ...beforeAging, runEvents: [...newerEvents, ...beforeAging.runEvents] });
  assert.equal(readFleet(db.read()).runEvents.some(event => event.id === resolved.runEvent!.id), false, "the bounded history fixture must evict the original event");
  const idempotent = await reconcileExternalFleetOperationForUser(db.sql, "owner-a", {
    runId: run.id, operationId: run.externalOperation!.id, disposition: "confirmed_dispatched_no_result",
  }, "2026-11-25T12:02:00.000Z");
  assert.equal(idempotent.ok, true);
  if (idempotent.ok) assert.deepEqual(idempotent.runEvent, resolved.runEvent, "an idempotent response restores and returns the same persisted event");
  assert.equal(db.read().runEvents.filter(event => event.runId === run.id && event.kind === "external_operation_reconciled").length, 1);
  const conflict = await reconcileExternalFleetOperationForUser(db.sql, "owner-a", {
    runId: run.id, operationId: run.externalOperation!.id, disposition: "confirmed_not_sent",
  }, "2026-11-25T12:02:00.000Z");
  assert.equal(conflict.ok, false);
});

test("owner reconciliation preserves an already canceled run and never reopens it", async () => {
  const ws = preparedGmail(); const db = database(ws);
  const uncertain = await runExternalFleetStep(db.sql, "owner-a", input(ws), {
    now: () => NOW, id: () => "external:canceled", stop: async () => "off",
    execute: async () => { throw Error("response lost"); },
  });
  assert.equal(uncertain.run!.externalOperation?.state, "unknown");
  const canceled = db.read(); canceled.runs[0] = { ...canceled.runs[0]!, state: "canceled" }; db.write(canceled);
  const resolved = await reconcileExternalFleetOperationForUser(db.sql, "owner-a", {
    runId: ws.runs[0]!.id, operationId: "external:canceled", disposition: "confirmed_not_sent",
  }, "2026-11-25T12:01:00.000Z");
  assert.equal(resolved.ok, true);
  if (!resolved.ok) return;
  assert.equal(resolved.run.state, "canceled");
  assert.equal(resolved.run.externalOperation?.state, "reconciled_not_sent");
  const forged = preserveServerRunAuthority(db.read().runs, [{ ...resolved.run, state: "queued" } as AgentRun])[0]!;
  assert.equal(forged.state, "canceled");
});

test("stale dispatching claims wait for two minutes and require exact current-step binding", () => {
  const ws = preparedGmail(); const run = ws.runs[0]!;
  const dispatching = { ...run, state: "running" as const, pendingApproval: undefined,
    externalOperation: { id: "external:stale", stepId: run.plan[0]!.id, state: "dispatching" as const, startedAt: NOW } };
  const staleWs = { ...ws, runs: [dispatching] };
  const tooSoonAt = new Date(Date.parse(NOW) + FLEET_EXTERNAL_RECONCILIATION_DELAY_MS - 1).toISOString();
  const tooSoon = reconcileFleetExternalOperation(staleWs, run.id, "external:stale", "confirmed_not_sent", tooSoonAt);
  assert.equal(tooSoon.ok, false);
  if (!tooSoon.ok) assert.match(tooSoon.error, /wait at least two minutes/i);
  const invalidAt = reconcileFleetExternalOperation(staleWs, run.id, "external:stale", "confirmed_not_sent", "not-a-timestamp");
  assert.equal(invalidAt.ok, false);
  if (!invalidAt.ok) assert.match(invalidAt.error, /timestamp is invalid/);
  const beforeClaim = reconcileFleetExternalOperation(staleWs, run.id, "external:stale", "confirmed_not_sent", "2026-11-25T11:59:59.999Z");
  assert.equal(beforeClaim.ok, false);
  const wrongId = reconcileFleetExternalOperation(staleWs, run.id, "external:other", "confirmed_not_sent", "2026-11-25T12:03:00.000Z");
  assert.equal(wrongId.ok, false);
  const wrongStep = reconcileFleetExternalOperation({ ...staleWs, runs: [{ ...dispatching, externalOperation: { ...dispatching.externalOperation!, stepId: "different-step" } }] }, run.id, "external:stale", "confirmed_not_sent", "2026-11-25T12:03:00.000Z");
  assert.equal(wrongStep.ok, false);
  if (!wrongStep.ok) assert.match(wrongStep.error, /does not match the current/);
  const readyAt = new Date(Date.parse(NOW) + FLEET_EXTERNAL_RECONCILIATION_DELAY_MS).toISOString();
  const ready = reconcileFleetExternalOperation(staleWs, run.id, "external:stale", "confirmed_not_sent", readyAt);
  assert.equal(ready.ok, true);
});
