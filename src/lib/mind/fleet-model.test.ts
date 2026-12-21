import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sql } from "../db.ts";
import { addAgentFromTemplate, approveRunAction, enqueueRun, tickFleet, type AgentRun } from "./fleet.ts";
import { executeFleetModelStep } from "./fleet-model.server.ts";
import { emptyWorkspace } from "./workspace.ts";
import { preserveServerRunAuthority, snapshotRevision, updateOwnerWorkspace } from "./store.ts";
import type { UsageReceipt } from "./usage-ledger.ts";

function fixture(provider = "gemini") {
  const at = new Date().toISOString();
  const made = addAgentFromTemplate(emptyWorkspace(), "Personal assistant", at);
  if (!made.ok) throw Error(made.error);
  made.ws.agents[0] = { ...made.ws.agents[0], instructions: "Answer with fixture evidence", tools: ["model"], chatProvider: provider };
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
  return { sql, queued: reviewed, read: () => JSON.parse(snapshot) };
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
  assert.equal(f.read().runs[0].result, "Fixture provider answered");
  assert.equal(f.read().runs[0].pendingApproval, undefined);
  assert.equal(f.read().runs[0].approvalHistory?.at(-1)?.state, "consumed");
  assert.equal(f.read().runs[0].modelOperation?.approvalId, f.queued.run.pendingApproval?.id);
  assert.equal(records.at(-1)?.promptTokens, 12);
  assert.equal(records.at(-1)?.requestId, "fixture-request");
});

test("C5 free-only and unconfirmed provider results cannot trigger a paid fallback or replay", async () => {
  const f = fixture();
  let calls = 0;
  const deps = { stop: async () => "off" as const, record: async () => {}, call: async (_owner: string, _provider: string, _text: string, dispatch: () => void) => { calls++; dispatch(); throw Error("fixture connection lost"); } };
  const input = { runId: f.queued.run.id, expectedRevision: snapshotRevision(f.queued.ws), allowPaid: true, freeOnly: true };
  assert.equal((await executeFleetModelStep(f.sql, "owner", input, deps)).ok, false);
  assert.equal(calls, 0);
  assert.equal((await executeFleetModelStep(f.sql, "owner", { ...input, freeOnly: false }, deps)).ok, true);
  const current = f.read();
  assert.equal(current.runs[0].modelOperation.state, "uncertain");
  await executeFleetModelStep(f.sql, "owner", { ...input, freeOnly: false, expectedRevision: snapshotRevision(current) }, deps);
  assert.equal(calls, 1);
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
    assert.equal(f.read().runs[0].modelOperation.state, "uncertain");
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
