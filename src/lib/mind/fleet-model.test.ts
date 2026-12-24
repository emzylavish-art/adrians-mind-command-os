import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sql } from "../db.ts";
import { addAgentFromTemplate, addCustomAgent, agentRunCapacity, approveRunAction, enqueueRun, fleetRunCapacity, hasUnresolvedRunOutcome, MAX_ACTIVE_FLEET_RUNS, modelCallsUsedForRun, pauseRun, tickFleet, type AgentRun } from "./fleet.ts";
import { executeFleetModelStep } from "./fleet-model.server.ts";
import { emptyWorkspace } from "./workspace.ts";
import { preserveServerRunAuthority, snapshotRevision, updateOwnerWorkspace } from "./store.ts";
import type { Workspace } from "./types.ts";
import type { UsageReceipt } from "./usage-ledger.ts";

function fixture(provider = "gemini", maxConcurrentRuns = 1, maxModelCalls = 8) {
  const at = new Date().toISOString();
  const made = addAgentFromTemplate(emptyWorkspace(), "Personal assistant", at);
  if (!made.ok) throw Error(made.error);
  made.ws.agents[0] = { ...made.ws.agents[0], instructions: "Answer with fixture evidence", tools: ["model"], chatProvider: provider, maxConcurrentRuns, maxModelCalls };
  const queued = enqueueRun(made.ws, made.agent.id, "Use my exact instruction");
  if (!queued.ok) throw Error(queued.error);
  const requested = tickFleet(queued.ws, { now: at, workerId: "review-fixture" });
  const pending = requested.runs.find(run => run.id === queued.run.id)?.pendingApproval;
  if (!pending) throw Error("The model step did not request approval.");
  const approved = approveRunAction(requested, queued.run.id, pending.id, at);
  const approvedRun = approved.runs.find(run => run.id === queued.run.id);
  if (!approvedRun || approvedRun.pendingApproval?.state !== "granted") throw Error("The exact model-step approval was not granted.");
  const reviewed = { ...queued, ws: approved, run: approvedRun };
  let snapshot = JSON.stringify(reviewed.ws);
  const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = strings.join(" ");
    if (query.includes("select payload")) return [{ payload: JSON.parse(snapshot) }];
    if (query.includes("insert into mind_snapshot") && values.length === 2) snapshot = String(values[1]);
    return [];
  }) as Sql;
  sql.query = async () => [];
  let tail = Promise.resolve();
  sql.transaction = async (fn) => {
    const prior = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => { release = resolve; });
    await prior;
    try { return await fn(sql); } finally { release(); }
  };
  return { sql, queued: reviewed, read: (): Workspace => JSON.parse(snapshot) };
}

function withActiveLeases(input: Workspace, count: number, now: string): Workspace {
  let ws = input;
  const leaseUntil = new Date(Date.parse(now) + 60_000).toISOString();
  for (let index = 0; index < count; index += 1) {
    const added = addCustomAgent(ws, { name: `Occupied ${index}`, instructions: "Read projects only.", tools: ["list_projects"], maxConcurrentRuns: 1 }, now);
    if (!added.ok) throw new Error(added.error);
    const queued = enqueueRun(added.ws, added.agent.id, "List projects", now);
    if (!queued.ok) throw new Error(queued.error);
    ws = { ...queued.ws, runs: queued.ws.runs.map(run => run.id === queued.run.id ? {
      ...run, state: "running" as const, workerId: `occupier-${index}`, leaseUntil,
    } : run) };
  }
  return ws;
}

test("direct model dispatch refuses a run without an exact, current approval", async () => {
  const f = fixture();
  const unapproved = { ...f.queued.ws, runs: f.queued.ws.runs.map(run => ({ ...run, pendingApproval: undefined, approvalHistory: [], state: "queued" as const })) };
  await updateOwnerWorkspace(f.sql, "owner", () => ({ workspace: unapproved, result: undefined }));
  const current = f.read();
  let calls = 0;
  const result = await executeFleetModelStep(f.sql, "owner", { runId: f.queued.run.id, expectedRevision: snapshotRevision(current), freeOnly: false, allowPaid: true }, {
    stop: async () => "off",
    record: async () => {},
    call: async () => { calls++; return { ok: true, text: "Should not be called" }; },
  });
  assert.equal(result.ok, false);
  assert.equal(calls, 0);
  assert.equal(f.read().runs[0].modelOperation, undefined);
});

test("an explicit stale approval ID cannot authorize the current durable model claim", async () => {
  const f = fixture();
  let calls = 0;
  const result = await executeFleetModelStep(f.sql, "owner", {
    runId: f.queued.run.id, approvalId: "another-owner-approved-a-different-step", expectedRevision: snapshotRevision(f.queued.ws), freeOnly: false, allowPaid: true,
  }, {
    stop: async () => "off", record: async () => {},
    call: async () => { calls++; return { ok: true, text: "Must not be called" }; },
  });
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /exact reviewed model authorization changed/);
  assert.equal(calls, 0);
  assert.equal(f.read().runs[0]!.modelOperation, undefined);
});

test("durable model claims respect the workspace ceiling across other agents", async () => {
  const f = fixture();
  const at = new Date().toISOString();
  const full = withActiveLeases(f.queued.ws, MAX_ACTIVE_FLEET_RUNS, at);
  await updateOwnerWorkspace(f.sql, "owner", () => ({ workspace: full, result: undefined }));
  const current = f.read();
  assert.deepEqual(fleetRunCapacity(current, at), { available: false, active: 8, limit: 8 });
  const modelRun = current.runs.find(run => run.id === f.queued.run.id)!;
  let receipts = 0, calls = 0;

  const result = await executeFleetModelStep(f.sql, "owner", {
    runId: modelRun.id, approvalId: modelRun.pendingApproval!.id, expectedRevision: snapshotRevision(current), freeOnly: false, allowPaid: true,
  }, {
    now: () => at, stop: async () => "off", record: async () => { receipts++; },
    call: async () => { calls++; return { ok: true, text: "Must not be sent" }; },
  });
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /Workspace active-run limit reached \(8\/8\)/);
  assert.equal(receipts, 0);
  assert.equal(calls, 0);
  const saved = f.read().runs.find(run => run.id === modelRun.id)!;
  assert.equal(saved.modelOperation, undefined);
  assert.equal(saved.pendingApproval?.state, "granted", "capacity refusal preserves the reviewed authorization without claiming work");
});

test("a model claim is revalidated at the provider boundary after owner authorization changes", async () => {
  const f = fixture();
  let adapterCalls = 0;
  let providerRequests = 0;
  let authorizedAtBoundary: boolean | undefined;
  const result = await executeFleetModelStep(f.sql, "owner", {
    runId: f.queued.run.id, approvalId: f.queued.run.pendingApproval!.id,
    expectedRevision: snapshotRevision(f.queued.ws), freeOnly: false, allowPaid: true,
  }, {
    stop: async () => "off", record: async () => {},
    call: async (_owner, _provider, _text, dispatched, _signal, options) => {
      adapterCalls++;
      const paused = pauseRun(f.read(), f.queued.run.id);
      await updateOwnerWorkspace(f.sql, "owner", () => ({ workspace: paused, result: undefined }));
      authorizedAtBoundary = await options.authorizeDispatch();
      if (authorizedAtBoundary) {
        providerRequests++;
        dispatched();
        return { ok: true, text: "Must not be sent after pause" };
      }
      return { ok: false, text: "", error: "The run was paused before provider dispatch." };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(adapterCalls, 1);
  assert.equal(authorizedAtBoundary, false);
  assert.equal(providerRequests, 0);
  assert.equal(result.dispatched, false);
  assert.equal(f.read().runs[0]!.state, "paused");
  assert.equal(f.read().runs[0]!.step, 0);
  assert.equal(f.read().runs[0]!.modelOperation, undefined);
});

test("an unknown stop outcome blocks durable model dispatch before provider invocation", async () => {
  const f = fixture();
  const uncertain = {
    ...f.queued.ws,
    runs: f.queued.ws.runs.map(run => ({ ...run, stopDispatchOutcome: "outcome_unknown" as const })),
  };
  await updateOwnerWorkspace(f.sql, "owner", () => ({ workspace: uncertain, result: undefined }));
  const current = f.read();
  let calls = 0;
  const result = await executeFleetModelStep(f.sql, "owner", {
    runId: f.queued.run.id, expectedRevision: snapshotRevision(current), freeOnly: false, allowPaid: true,
  }, { stop: async () => "off", record: async () => {}, call: async () => { calls++; return { ok: true, text: "Must not run" }; } });
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /unresolved/);
  assert.equal(calls, 0);
  assert.equal(f.read().runs[0]!.modelOperation, undefined);
});

test("a model adapter success without its dispatch callback is fenced as unconfirmed", async () => {
  const f = fixture(); let calls = 0;
  const receipts: UsageReceipt[] = [];
  const result = await executeFleetModelStep(f.sql, "owner", {
    runId: f.queued.run.id, expectedRevision: snapshotRevision(f.queued.ws), freeOnly: false, allowPaid: true,
  }, {
    stop: async () => "off",
    record: async (_sql, _owner, receipt) => { receipts.push(receipt); },
    call: async () => {
      calls++;
      return { ok: true, text: "Unverified adapter answer", model: "fixture-model", requestId: "fixture-request", usage: { prompt_tokens: 9, completion_tokens: 2 } };
    },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.dispatched, false, "the callback was not observed; this is not proof the provider call was not sent");
  assert.equal(calls, 1);
  assert.equal(receipts.at(-1)?.outcome, "unconfirmed");
  assert.equal(receipts.at(-1)?.dispatched, false);
  assert.equal(receipts.at(-1)?.model, "fixture-model");
  assert.equal(receipts.at(-1)?.requestId, "fixture-request");
  assert.equal(receipts.at(-1)?.promptTokens, 9);
  assert.equal(receipts.at(-1)?.completionTokens, 2);
  const run = result.ws.runs[0]!;
  assert.equal(run.step, 0);
  assert.equal(run.result, "");
  assert.equal(run.stepResults?.length ?? 0, 0, "unverified adapter text is not accepted as task evidence");
  assert.equal(run.modelOperation?.state, "uncertain");
  assert.equal(hasUnresolvedRunOutcome(run), true);
  assert.equal(modelCallsUsedForRun(run), 1);
  assert.deepEqual(agentRunCapacity(result.ws, run.agentId, new Date().toISOString()), { available: false, active: 1, limit: 1 });

  const retried = await executeFleetModelStep(f.sql, "owner", {
    runId: run.id, expectedRevision: snapshotRevision(f.read()), freeOnly: false, allowPaid: true,
  }, {
    stop: async () => "off", record: async () => {}, call: async () => { calls++; return { ok: true, text: "Must not be retried" }; },
  });
  assert.equal(retried.ok, false);
  assert.match(retried.error ?? "", /already started|unresolved/i);
  assert.equal(calls, 1);
});

test("an initial model stop-read exception refuses before claim, usage receipt, or provider call", async () => {
  const f = fixture(); const before = JSON.stringify(f.read());
  const receipts: UsageReceipt[] = []; let calls = 0;
  const result = await executeFleetModelStep(f.sql, "owner", {
    runId: f.queued.run.id, expectedRevision: snapshotRevision(f.queued.ws), freeOnly: false, allowPaid: true,
  }, {
    stop: async () => { throw new Error("Synthetic stop read failure"); },
    record: async (_sql, _owner, receipt) => { receipts.push(receipt); },
    call: async () => { calls++; return { ok: true, text: "Must not run" }; },
  });
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /emergency stop|could not be verified/i);
  assert.equal(calls, 0);
  assert.equal(receipts.length, 0);
  assert.equal(JSON.stringify(f.read()), before);
});

test("a pre-provider model stop-read exception settles as not-dispatched", async () => {
  const f = fixture(); let reads = 0; let calls = 0;
  const receipts: UsageReceipt[] = [];
  const result = await executeFleetModelStep(f.sql, "owner", {
    runId: f.queued.run.id, expectedRevision: snapshotRevision(f.queued.ws), freeOnly: false, allowPaid: true,
  }, {
    stop: async () => { if (++reads === 2) throw new Error("Synthetic stop read failure"); return "off"; },
    record: async (_sql, _owner, receipt) => { receipts.push(receipt); },
    call: async () => { calls++; return { ok: true, text: "Must not run" }; },
  });
  assert.equal(result.ok, true);
  assert.equal(result.dispatched, false);
  assert.equal(calls, 0);
  assert.equal(receipts.at(-1)?.outcome, "rejected_before_dispatch");
  assert.equal(receipts.at(-1)?.dispatched, false);
  assert.equal(f.read().runs[0]!.modelOperation, undefined);
  assert.equal(hasUnresolvedRunOutcome(f.read().runs[0]!), false);
});

test("a final stop-read exception preserves a confirmed model result and halts follow-on work", async () => {
  const f = fixture(); let reads = 0; let calls = 0;
  const receipts: UsageReceipt[] = [];
  const result = await executeFleetModelStep(f.sql, "owner", {
    runId: f.queued.run.id, expectedRevision: snapshotRevision(f.queued.ws), freeOnly: false, allowPaid: true,
  }, {
    stop: async () => { if (++reads === 3) throw new Error("Synthetic final stop read failure"); return "off"; },
    record: async (_sql, _owner, receipt) => { receipts.push(receipt); },
    call: async (_owner, _provider, _prompt, dispatch) => {
      calls++; dispatch(); return { ok: true, text: "Confirmed fixture answer", model: "fixture-model", requestId: "fixture-request" };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.dispatched, true);
  assert.equal(calls, 1);
  assert.equal(receipts.at(-1)?.outcome, "completed");
  assert.equal(receipts.at(-1)?.dispatched, true);
  assert.equal(result.ws.halted, true);
  const run = result.ws.runs[0]!;
  assert.equal(run.state, "canceled");
  assert.equal(run.step, 1);
  assert.equal(run.stepResults?.[0]?.text, "Confirmed fixture answer");
  assert.equal(run.modelOperation?.state, "completed");
  assert.equal(run.stopDispatchOutcome, "confirmed_result");
});

test("a final stop-read exception keeps an uncertain dispatched model claim fenced", async () => {
  const f = fixture(); let reads = 0; let calls = 0;
  const receipts: UsageReceipt[] = [];
  const result = await executeFleetModelStep(f.sql, "owner", {
    runId: f.queued.run.id, expectedRevision: snapshotRevision(f.queued.ws), freeOnly: false, allowPaid: true,
  }, {
    stop: async () => { if (++reads === 3) throw new Error("Synthetic final stop read failure"); return "off"; },
    record: async (_sql, _owner, receipt) => { receipts.push(receipt); },
    call: async (_owner, _provider, _prompt, dispatch) => {
      calls++; dispatch(); return { ok: false, text: "", error: "Synthetic lost reply" };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.dispatched, true);
  assert.equal(calls, 1);
  assert.equal(receipts.at(-1)?.outcome, "unconfirmed");
  assert.equal(receipts.at(-1)?.dispatched, true);
  assert.equal(result.ws.halted, true);
  const run = result.ws.runs[0]!;
  assert.equal(run.modelOperation?.state, "uncertain");
  assert.equal(run.stopDispatchOutcome, "outcome_unknown");
  assert.equal(hasUnresolvedRunOutcome(run), true);
  assert.equal(modelCallsUsedForRun(run), 1);

  const retried = await executeFleetModelStep(f.sql, "owner", {
    runId: run.id, expectedRevision: snapshotRevision(f.read()), freeOnly: false, allowPaid: true,
  }, {
    stop: async () => "off", record: async () => {}, call: async () => { calls++; return { ok: true, text: "Must not be retried" }; },
  });
  assert.equal(retried.ok, false);
  assert.equal(calls, 1);
});

test("an unresolved external claim blocks a durable model replacement", async () => {
  const f = fixture();
  const unresolved = {
    ...f.queued.ws,
    runs: f.queued.ws.runs.map(run => ({
      ...run,
      externalOperation: { id: "external-unknown", stepId: run.plan[run.step]!.id, state: "unknown" as const, startedAt: new Date().toISOString() },
    })),
  };
  await updateOwnerWorkspace(f.sql, "owner", () => ({ workspace: unresolved, result: undefined }));
  const current = f.read();
  let calls = 0;
  const result = await executeFleetModelStep(f.sql, "owner", {
    runId: f.queued.run.id, expectedRevision: snapshotRevision(current), freeOnly: false, allowPaid: true,
  }, { stop: async () => "off", record: async () => {}, call: async () => { calls++; return { ok: true, text: "Must not run" }; } });
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /unresolved/);
  assert.equal(calls, 0);
  assert.equal(f.read().runs[0]!.modelOperation, undefined);
});

test("a local unknown adapter receipt consumes capacity and blocks a durable model claim", async () => {
  const f = fixture("gemini", 1);
  const first = f.queued.run;
  const now = new Date().toISOString();
  const uncertain = tickFleet(f.queued.ws, { now, workerId: "local-adapter", model: () => { throw Error("connection dropped"); } });
  const uncertainRun = uncertain.runs.find(run => run.id === first.id)!;
  assert.equal(uncertainRun.externalOperation?.state, "unknown");
  await updateOwnerWorkspace(f.sql, "owner", () => ({ workspace: uncertain, result: undefined }));

  const second = enqueueRun(uncertain, first.agentId, "Analyze another reviewed fixture");
  assert.ok(second.ok);
  if (!second.ok) return;
  const requested = tickFleet({ ...second.ws, runs: [second.run] }, { now, workerId: "review-second" }).runs[0]!;
  assert.equal(requested.state, "waiting_approval");
  const withRequest = { ...second.ws, runs: second.ws.runs.map(run => run.id === requested.id ? requested : run) };
  const approved = approveRunAction(withRequest, requested.id, requested.pendingApproval!.id, now);
  await updateOwnerWorkspace(f.sql, "owner", () => ({ workspace: approved, result: undefined }));

  const current = f.read();
  let calls = 0;
  const result = await executeFleetModelStep(f.sql, "owner", {
    runId: requested.id, expectedRevision: snapshotRevision(current), freeOnly: false, allowPaid: true,
  }, { stop: async () => "off", record: async () => {}, call: async () => { calls++; return { ok: true, text: "Must remain queued" }; } });
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /concurrent-run limit/);
  assert.equal(calls, 0);
  assert.equal(f.read().runs.find(run => run.id === first.id)!.externalOperation?.state, "unknown");
  assert.equal(f.read().runs.find(run => run.id === requested.id)!.state, "queued");
});

test("durable model claims admit each configured cap above one", { timeout: 10_000 }, async () => {
  for (const limit of [2, 3, 4]) {
    const f = fixture("gemini", limit);
    const original = f.queued.run;
    let staged = f.queued.ws;
    const extraIds: string[] = [];
    for (let index = 0; index < limit; index++) {
      const queued = enqueueRun(staged, original.agentId, `Use approved model step ${index + 2}`);
      if (!queued.ok) throw new Error(queued.error);
      staged = queued.ws;
      extraIds.push(queued.run.id);
    }

    const reviewable = new Map<string, AgentRun>();
    for (const id of extraIds) {
      const run = staged.runs.find(item => item.id === id)!;
      const reviewed = tickFleet({ ...staged, runs: [run] }, { now: new Date().toISOString(), workerId: `review-${run.id}` }).runs[0]!;
      assert.equal(reviewed.state, "waiting_approval");
      assert.equal(reviewed.pendingApproval?.state, "requested");
      reviewable.set(id, reviewed);
    }
    let approved = { ...staged, runs: staged.runs.map(run => reviewable.get(run.id) ?? run) };
    for (const id of extraIds) {
      const run = approved.runs.find(item => item.id === id)!;
      approved = approveRunAction(approved, id, run.pendingApproval!.id);
      assert.equal(approved.runs.find(item => item.id === id)?.pendingApproval?.state, "granted");
    }
    const extraRuns = extraIds.map(id => approved.runs.find(run => run.id === id)!);
    const activeRuns = [original, ...extraRuns.slice(0, limit - 1)];
    const blockedRun = extraRuns[limit - 1]!;
    await updateOwnerWorkspace(f.sql, "owner", () => ({ workspace: approved, result: undefined }));

    let calls = 0;
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const started = Array.from({ length: limit }, () => {
      let resolve!: () => void;
      const promise = new Promise<void>(done => { resolve = done; });
      return { promise, resolve };
    });
    const call = async (_owner: string, _provider: string, _prompt: string, dispatched: () => void) => {
      const index = calls++;
      dispatched();
      started[index]?.resolve();
      await hold;
      return { ok: true, text: `Durable model result ${index + 1}` };
    };
    const runModel = (run: AgentRun) => executeFleetModelStep(f.sql, "owner", {
      runId: run.id, expectedRevision: snapshotRevision(f.read()), freeOnly: false, allowPaid: true,
    }, { stop: async () => "off", record: async () => {}, call });
    const dispatches: Array<ReturnType<typeof executeFleetModelStep>> = [];
    for (const [index, run] of activeRuns.entries()) {
      dispatches.push(runModel(run));
      await started[index]!.promise;
    }

    let blockedCalls = 0;
    const blocked = await executeFleetModelStep(f.sql, "owner", {
      runId: blockedRun.id, expectedRevision: snapshotRevision(f.read()), freeOnly: false, allowPaid: true,
    }, { stop: async () => "off", record: async () => {}, call: async () => { blockedCalls++; return { ok: true, text: "Must remain queued" }; } });
    release();
    const outcomes = await Promise.all(dispatches);
    assert.equal(blocked.ok, false, `cap ${limit}`);
    assert.match(blocked.error ?? "", /concurrent-run limit/);
    assert.equal(calls, limit);
    assert.equal(blockedCalls, 0);
    assert.ok(outcomes.every(result => result.ok), `active claims were accepted at cap ${limit}`);
    for (const run of activeRuns) {
      const settled = f.read().runs.find(item => item.id === run.id)!;
      assert.equal(settled.step, 1, `model result persisted for ${run.id}`);
      assert.equal(settled.modelOperation?.state, "completed", `model claim settled for ${run.id}`);
    }
    const stillQueued = f.read().runs.find(run => run.id === blockedRun.id)!;
    assert.equal(stillQueued.state, "queued");
    assert.equal(stillQueued.pendingApproval?.state, "granted");

    const afterSlotFrees = await runModel(blockedRun);
    assert.equal(afterSlotFrees.ok, true);
    assert.equal(calls, limit + 1);
    const afterRetry = f.read().runs.find(run => run.id === blockedRun.id)!;
    assert.equal(afterRetry.step, 1);
    assert.equal(afterRetry.modelOperation?.state, "completed");
  }
});

test("expired model approval is refused before provider dispatch", async () => {
  const f = fixture();
  const expired = {
    ...f.queued.ws,
    runs: f.queued.ws.runs.map(run => ({
      ...run,
      pendingApproval: run.pendingApproval ? { ...run.pendingApproval, expiresAt: "2025-12-31T23:59:59.000Z" } : undefined,
    })),
  };
  await updateOwnerWorkspace(f.sql, "owner", () => ({ workspace: expired, result: undefined }));
  const current = f.read();
  let calls = 0;
  const result = await executeFleetModelStep(f.sql, "owner", { runId: f.queued.run.id, expectedRevision: snapshotRevision(current), freeOnly: false, allowPaid: true }, {
    stop: async () => "off",
    record: async () => {},
    call: async () => { calls++; return { ok: true, text: "Should not be called" }; },
  });
  assert.equal(result.ok, false);
  assert.equal(calls, 0);
});

test("a stale or changed model approval cannot authorize a different plan", async () => {
  const f = fixture();
  const changed = { ...f.queued.ws, runs: f.queued.ws.runs.map(run => ({ ...run, goal: "Different goal" })) };
  await updateOwnerWorkspace(f.sql, "owner", () => ({ workspace: changed, result: undefined }));
  const current = f.read();
  let calls = 0;
  const result = await executeFleetModelStep(f.sql, "owner", { runId: f.queued.run.id, expectedRevision: snapshotRevision(current), freeOnly: false, allowPaid: true }, {
    stop: async () => "off",
    record: async () => {},
    call: async () => { calls++; return { ok: true, text: "Should not be called" }; },
  });
  assert.equal(result.ok, false);
  assert.equal(calls, 0);
});

test("distinct model runs for one agent cannot overlap beyond its concurrency cap", async () => {
  const f = fixture();
  const firstRun = f.queued.run;
  const at = new Date().toISOString();
  const secondQueued = enqueueRun(f.queued.ws, firstRun.agentId, "Use the same bounded model route again", at);
  assert.ok(secondQueued.ok);
  if (!secondQueued.ok) return;
  const secondRequested = tickFleet({ ...secondQueued.ws, runs: [secondQueued.run] }, { now: at, workerId: "second-review" }).runs[0]!;
  const combined = { ...secondQueued.ws, runs: secondQueued.ws.runs.map(run => run.id === secondRequested.id ? secondRequested : run) };
  const secondApproved = approveRunAction(combined, secondRequested.id, secondRequested.pendingApproval!.id, at);
  await updateOwnerWorkspace(f.sql, "owner", () => ({ workspace: secondApproved, result: undefined }));
  const firstSaved = f.read().runs.find((run: AgentRun) => run.id === firstRun.id)!;
  const secondSaved = f.read().runs.find((run: AgentRun) => run.id === secondRequested.id)!;

  let release!: () => void;
  let started!: () => void;
  const startedPromise = new Promise<void>(resolve => { started = resolve; });
  const waitForRelease = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  const firstDispatch = executeFleetModelStep(f.sql, "owner", {
    runId: firstSaved.id, expectedRevision: snapshotRevision(f.read()), freeOnly: false, allowPaid: true,
  }, {
    stop: async () => "off",
    record: async () => {},
    call: async (_owner, _provider, _prompt, dispatched) => {
      calls++;
      dispatched();
      started();
      await waitForRelease;
      return { ok: true, text: "First model result", model: "fixture-model" };
    },
  });
  await startedPromise;
  const blocked = await executeFleetModelStep(f.sql, "owner", {
    runId: secondSaved.id, expectedRevision: snapshotRevision(f.read()), freeOnly: false, allowPaid: true,
  }, {
    stop: async () => "off",
    record: async () => {},
    call: async () => { calls++; return { ok: true, text: "Must stay blocked" }; },
  });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error ?? "", /concurrent-run limit/);
  assert.equal(calls, 1);
  release();
  assert.equal((await firstDispatch).ok, true);
});

test("C5 two workers claim one model operation and record its actual provider usage", async () => {
  const f = fixture();
  const records: UsageReceipt[] = [];
  let calls = 0;
  const input = { runId: f.queued.run.id, expectedRevision: snapshotRevision(f.queued.ws), freeOnly: false, allowPaid: true };
  const deps = {
    stop: async () => "off" as const,
    call: async (_owner: string, provider: string, prompt: string, dispatch: () => void) => {
      dispatch(); calls++;
      assert.equal(provider, "gemini");
      assert.match(prompt, /Answer with fixture evidence/);
      return { ok: true, text: "Fixture provider answered", model: "fixture-gemini", usage: { prompt_tokens: 12, completion_tokens: 3 }, requestId: "fixture-request" };
    },
    record: async (_sql: Sql, _owner: string, receipt: UsageReceipt) => { records.push(receipt); },
  };
  const results = await Promise.all([executeFleetModelStep(f.sql, "owner", input, deps), executeFleetModelStep(f.sql, "owner", input, deps)]);
  assert.equal(calls, 1);
  assert.equal(results.filter((result) => result.ok).length, 1);
  assert.equal(results.find((result) => result.ok)?.dispatched, true);
  assert.equal(f.read().runs[0].result, "Fixture provider answered");
  assert.equal(modelCallsUsedForRun(f.read().runs[0]!), 1, "a confirmed provider receipt consumes exactly one run call");
  assert.equal(f.read().runs[0].pendingApproval, undefined);
  assert.equal(f.read().runs[0].approvalHistory?.at(-1)?.state, "consumed");
  assert.equal(f.read().runs[0].modelOperation?.approvalId, f.queued.run.pendingApproval?.id);
  assert.equal(records.at(-1)?.promptTokens, 12);
  assert.equal(records.at(-1)?.requestId, "fixture-request");
});

test("C5 free-only and unconfirmed provider results cannot trigger a paid fallback or replay", async () => {
  const f = fixture("gemini", 1, 1);
  let calls = 0;
  const deps = { stop: async () => "off" as const, record: async () => {}, call: async (_owner: string, _provider: string, _text: string, dispatch: () => void) => { calls++; dispatch(); throw Error("fixture connection lost"); } };
  const input = { runId: f.queued.run.id, expectedRevision: snapshotRevision(f.queued.ws), allowPaid: true, freeOnly: true };
  assert.equal((await executeFleetModelStep(f.sql, "owner", input, deps)).ok, false);
  assert.equal(calls, 0);
  const dispatchedResult = await executeFleetModelStep(f.sql, "owner", { ...input, freeOnly: false }, deps);
  assert.equal(dispatchedResult.ok, true);
  if (dispatchedResult.ok) assert.equal(dispatchedResult.dispatched, true);
  const current = f.read();
  assert.equal(current.runs[0].modelOperation?.state, "uncertain");
  assert.equal(modelCallsUsedForRun(current.runs[0]!), 1, "an uncertain dispatch reserves its per-run slot");
  const retry = await executeFleetModelStep(f.sql, "owner", { ...input, freeOnly: false, expectedRevision: snapshotRevision(current) }, deps);
  assert.equal(retry.ok, false);
  assert.equal(calls, 1);
});

test("a known pre-dispatch refusal releases the claimed model-call slot", async () => {
  const f = fixture("gemini", 1, 1);
  let calls = 0;
  const result = await executeFleetModelStep(f.sql, "owner", {
    runId: f.queued.run.id, expectedRevision: snapshotRevision(f.queued.ws), freeOnly: false, allowPaid: true,
  }, {
    stop: async () => "off",
    record: async () => {},
    call: async () => { calls++; return { ok: false, text: "", error: "Financial policy refused dispatch." }; },
  });
  assert.equal(result.ok, true, "the durable refusal receipt is saved on the run");
  if (result.ok) assert.equal(result.dispatched, false);
  assert.equal(calls, 1, "the adapter was checked, but it did not invoke the provider transport");
  const run = f.read().runs[0]!;
  assert.equal(run.modelOperation, undefined);
  assert.equal(modelCallsUsedForRun(run), 0, "known-not-sent work does not consume a provider-call budget");
});

test("persistent model calls cannot opt into paid dispatch and honor check-in and duration gates", async () => {
  const f = fixture("nemotron", 1, 1);
  const now = f.queued.run.createdAt;
  const later = new Date(Date.parse(now) + 60 * 60_000).toISOString();
  const persistent = {
    enabled: true as const, startedAt: now, deadlineAt: later, checkInMinutes: 15 as const,
    nextCheckInAt: new Date(Date.parse(now) + 15 * 60_000).toISOString(), maxModelCalls: 1,
    modelCallsUsed: 0, freeOnly: true as const, lastCheckpointAt: now,
  };
  const hosted = {
    ...f.queued.ws,
    runs: f.queued.ws.runs.map(run => run.id === f.queued.run.id ? { ...run, executionTarget: "hosted-worker" as const, persistent } : run),
  };
  await updateOwnerWorkspace(f.sql, "owner", () => ({ workspace: hosted, result: undefined }));
  let calls = 0;
  const current = f.read();
  const paid = await executeFleetModelStep(f.sql, "owner", {
    runId: f.queued.run.id, approvalId: current.runs[0]!.pendingApproval!.id,
    expectedRevision: snapshotRevision(current), freeOnly: false, allowPaid: true,
  }, {
    stop: async () => "off", record: async () => {},
    call: async () => { calls++; return { ok: true, text: "Must remain free-only" }; }, now: () => now,
  });
  assert.equal(paid.ok, false);
  assert.match(paid.error ?? "", /Persistent runs are free-only/);
  assert.equal(calls, 0);
  assert.equal(f.read().runs[0]!.modelOperation, undefined);

  const due = {
    ...f.read(),
    runs: f.read().runs.map(run => run.id === f.queued.run.id ? {
      ...run, persistent: { ...persistent, nextCheckInAt: now },
    } : run),
  };
  await updateOwnerWorkspace(f.sql, "owner", () => ({ workspace: due, result: undefined }));
  const dueCurrent = f.read();
  const blocked = await executeFleetModelStep(f.sql, "owner", {
    runId: f.queued.run.id, approvalId: dueCurrent.runs[0]!.pendingApproval!.id,
    expectedRevision: snapshotRevision(dueCurrent), freeOnly: true, allowPaid: false,
  }, {
    stop: async () => "off", record: async () => {},
    call: async () => { calls++; return { ok: true, text: "Must wait for owner check-in" }; }, now: () => now,
  });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error ?? "", /owner check-in is due/);
  assert.equal(calls, 0);

  const expired = {
    ...f.read(),
    runs: f.read().runs.map(run => run.id === f.queued.run.id ? {
      ...run, persistent: { ...persistent, deadlineAt: now },
    } : run),
  };
  await updateOwnerWorkspace(f.sql, "owner", () => ({ workspace: expired, result: undefined }));
  const expiredCurrent = f.read();
  const durationBlocked = await executeFleetModelStep(f.sql, "owner", {
    runId: f.queued.run.id, approvalId: expiredCurrent.runs[0]!.pendingApproval!.id,
    expectedRevision: snapshotRevision(expiredCurrent), freeOnly: true, allowPaid: false,
  }, {
    stop: async () => "off", record: async () => {},
    call: async () => { calls++; return { ok: true, text: "Must stay within the deadline" }; }, now: () => now,
  });
  assert.equal(durationBlocked.ok, false);
  assert.match(durationBlocked.error ?? "", /duration limit expired/);
  assert.equal(calls, 0);

  const ready = { ...f.read(), runs: f.read().runs.map(run => run.id === f.queued.run.id ? { ...run, persistent } : run) };
  await updateOwnerWorkspace(f.sql, "owner", () => ({ workspace: ready, result: undefined }));
  const readyCurrent = f.read();
  const freeOnly = await executeFleetModelStep(f.sql, "owner", {
    runId: f.queued.run.id, approvalId: readyCurrent.runs[0]!.pendingApproval!.id,
    expectedRevision: snapshotRevision(readyCurrent), freeOnly: true, allowPaid: false,
  }, {
    stop: async () => "off", record: async () => {},
    call: async (_owner, _provider, _prompt, dispatched, _signal, options) => {
      assert.equal(options.freeOnly, true);
      calls++; dispatched(); return { ok: true, text: "Free-only persistent answer", model: "fixture-free" };
    }, now: () => now,
  });
  assert.equal(freeOnly.ok, true);
  if (freeOnly.ok) assert.equal(freeOnly.dispatched, true);
  assert.equal(calls, 1);
  assert.equal(f.read().runs[0]!.step, 1);
});

test("C5 a changed or unknown stop aborts active model transport and never replays the uncertain call", async () => {
  for (const stopped of ["on", "unknown"] as const) {
    const f = fixture();
    const records: UsageReceipt[] = [];
    let checks = 0, calls = 0, aborted = false, cleared = false;
    const deps = {
      stop: async () => cleared || ++checks < 3 ? "off" as const : stopped,
      record: async (_sql: Sql, _owner: string, row: UsageReceipt) => { records.push(row); },
      call: async (_owner: string, _provider: string, _text: string, dispatched: () => void, signal: AbortSignal) => {
        calls++; dispatched();
        return new Promise<{ ok: boolean; text: string }>((resolve) => {
          signal.addEventListener("abort", () => { aborted = true; resolve({ ok: false, text: "" }); }, { once: true });
        });
      },
    };
    const result = await executeFleetModelStep(f.sql, "owner", { runId: f.queued.run.id, expectedRevision: snapshotRevision(f.queued.ws), freeOnly: false, allowPaid: true }, deps);
    assert.equal(result.ok, true); assert.equal(aborted, true); assert.equal(calls, 1);
    assert.equal(f.read().halted, true);
    assert.equal(f.read().runs[0].modelOperation?.state, "uncertain");
    assert.equal(records.at(-1)?.outcome, "unconfirmed"); assert.equal(records.at(-1)?.dispatched, true);
    cleared = true;
    await updateOwnerWorkspace(f.sql, "owner", ws => ({ workspace: { ...ws, halted: false }, result: undefined }));
    const retry = await executeFleetModelStep(f.sql, "owner", { runId: f.queued.run.id, expectedRevision: snapshotRevision(f.read()), freeOnly: false, allowPaid: true }, deps);
    assert.equal(retry.ok, false); assert.equal(calls, 1);
  }
});

test("C5 fleet receipts preserve the selected Nemotron route while recording its actual provider and unknown model", async () => {
  const f = fixture("nemotron");
  const records: UsageReceipt[] = [];
  const result = await executeFleetModelStep(f.sql, "owner", { runId: f.queued.run.id, expectedRevision: snapshotRevision(f.queued.ws), freeOnly: true }, {
    stop: async () => "off",
    record: async (_sql, _owner, row) => { records.push(row); },
    call: async (_owner, provider, _text, dispatched) => { assert.equal(provider, "nemotron"); dispatched(); return { ok: true, text: "Fixture answer without model metadata" }; },
  });
  assert.equal(result.ok, true);
  assert.equal(records[0].provider, "openrouter");
  assert.equal(records[0].requestedModel, "nvidia/nemotron-3.5-lightning:free");
  assert.equal(records[0].model, "model unknown");
  assert.equal(records.at(-1)?.provider, "openrouter");
  assert.equal(records.at(-1)?.model, "model unknown");
});

test("account stop retains a completed provider answer without queuing another step", async () => {
  const f = fixture();
  let stopped = false;
  const result = await executeFleetModelStep(f.sql, "owner", { runId: f.queued.run.id, expectedRevision: snapshotRevision(f.queued.ws), freeOnly: false, allowPaid: true }, {
    stop: async () => stopped ? "on" : "off",
    record: async () => {},
    call: async (_owner, _provider, _text, mark) => { mark(); stopped = true; return { ok: true, text: "Completed before stop", model: "fixture-model" }; },
  });
  assert(result.ok);
  const run = result.workspace.runs.find(row => row.id === f.queued.run.id)!;
  assert.equal(run.state, "canceled");
  assert.equal(run.modelOperation?.state, "completed");
  assert.match(run.result, /Completed before stop/);
});

test("a stale browser snapshot cannot rewind, omit or manufacture a model operation", () => {
  const { queued } = fixture();
  const claim = { ...queued.run, state: "waiting_external" as const, modelOperation: { id: "claimed-operation", state: "claimed" as const, provider: "gemini" } };
  assert.deepEqual(preserveServerRunAuthority([claim], [queued.run])[0]?.modelOperation, claim.modelOperation);
  assert.deepEqual(preserveServerRunAuthority([claim], []), [claim]);
  assert.equal(preserveServerRunAuthority([], [claim])[0]?.modelOperation, undefined);
});
