import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sql } from "../db.ts";
import type { Workspace } from "./types.ts";
import { addCustomAgent, agentRunCapacity, approveRunAction, enqueueRun, hasUnresolvedRunOutcome, tickFleet, type AgentRun } from "./fleet.ts";
import { emptyWorkspace } from "./workspace.ts";
import { runExternalFleetStep, type ExternalFleetOutcome } from "./fleet-external.ts";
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
