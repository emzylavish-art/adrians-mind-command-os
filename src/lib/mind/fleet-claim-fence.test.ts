import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sql } from "../db.ts";
import { addAgentFromTemplate, approveRunAction, enqueueRun, tickFleet } from "./fleet.ts";
import { executeFleetModelStep } from "./fleet-model.server.ts";
import { addMemory, emptyWorkspace } from "./workspace.ts";
import type { Workspace } from "./types.ts";
import { snapshotRevision, updateOwnerWorkspace } from "./store.ts";
import type { UsageReceipt } from "./usage-ledger.ts";

function fixture(provider = "gemini") {
  const now = new Date().toISOString();
  const made = addAgentFromTemplate(emptyWorkspace(), "Personal assistant", now);
  if (!made.ok) throw Error(made.error);
  made.ws.agents[0] = { ...made.ws.agents[0], instructions: "Answer with fixture evidence", tools: ["model"], chatProvider: provider, memory: "on" };
  const noted = addMemory(made.ws, { scope: "global", text: "Synthetic private note", source: "fixture", projectId: null, chatId: null });
  const queued = enqueueRun(noted, made.agent.id, "Use my exact instruction");
  if (!queued.ok) throw Error(queued.error);
  const requested = tickFleet(queued.ws, { now, workerId: "review-fixture" });
  const pending = requested.runs.find(run => run.id === queued.run.id)?.pendingApproval;
  if (!pending) throw Error("The model step did not request approval.");
  const approved = approveRunAction(requested, queued.run.id, pending.id, now);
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

const changes: [string, (ws: Workspace) => Workspace][] = [
  ["pause", ws => ({ ...ws, runs: ws.runs.map(run => ({ ...run, state: "paused" })) })],
  ["cancel", ws => ({ ...ws, runs: ws.runs.map(run => ({ ...run, state: "canceled" })) })],
  ["archive agent", ws => ({ ...ws, agents: ws.agents.map(agent => ({ ...agent, archived: true })) })],
  ["agent revision", ws => ({ ...ws, agents: ws.agents.map(agent => ({ ...agent, version: agent.version + 1 })) })],
  ["revoke memory", ws => ({ ...ws, agents: ws.agents.map(agent => ({ ...agent, memory: "off" })) })],
  ["change retained note", ws => ({ ...ws, memories: ws.memories.map(note => ({ ...note, text: "Revised fixture note" })) })],
  ["archive retained note", ws => ({ ...ws, memories: ws.memories.map(note => ({ ...note, archived: true })) })],
  ["delete retained note", ws => ({ ...ws, memories: [] })],
  ["change note scope", ws => ({ ...ws, memories: ws.memories.map(note => ({ ...note, scope: "chat", chatId: "different-chat" })) })],
];

for (const [label, change] of changes) {
  test(`fleet claim rejects ${label} while its initial receipt is being written`, async () => {
    const f = fixture("nemotron");
    const receipts: UsageReceipt[] = [];
    let calls = 0;
    const result = await executeFleetModelStep(f.sql, "owner", {
      runId: f.queued.run.id, expectedRevision: snapshotRevision(f.queued.ws), freeOnly: true,
    }, {
      stop: async () => "off",
      record: async (_sql, owner, row) => {
        receipts.push(row);
        if (receipts.length === 1) await updateOwnerWorkspace(f.sql, owner, ws => ({ workspace: change(ws), result: undefined }));
      },
      call: async (_owner, _provider, _prompt, dispatch) => {
        calls++; dispatch(); return { ok: true, text: "Unexpected synthetic response" };
      },
    });
    assert(result.ok);
    assert.equal(calls, 0);
    assert.equal(receipts.length, 2);
    assert.equal(receipts[0].operationId, receipts[1].operationId);
    assert.equal(receipts.at(-1)?.outcome, "rejected_before_dispatch");
    assert.equal(receipts.at(-1)?.dispatched, false);
    assert.equal(f.read().runs[0].modelOperation, undefined);
    if (label === "pause") assert.equal(f.read().runs[0].state, "paused");
    if (label === "cancel") assert.equal(f.read().runs[0].state, "canceled");
  });
}

test("fleet claim permits unchanged context despite unrelated workspace edit", async () => {
  const f = fixture("nemotron");
  const receipts: UsageReceipt[] = [];
  let calls = 0;
  const result = await executeFleetModelStep(f.sql, "owner", {
    runId: f.queued.run.id, expectedRevision: snapshotRevision(f.queued.ws), freeOnly: true,
  }, {
    stop: async () => "off",
    record: async (_sql, owner, row) => {
      receipts.push(row);
      if (receipts.length === 1) await updateOwnerWorkspace(f.sql, owner, ws => ({
        workspace: addMemory(ws, { scope: "project", projectId: "other-project", chatId: null, text: "Unrelated fixture", source: "fixture" }),
        result: undefined,
      }));
    },
    call: async (_owner, _provider, prompt, dispatch) => {
      assert.match(prompt, /Synthetic private note/);
      assert.doesNotMatch(prompt, /Unrelated fixture/);
      calls++; dispatch(); return { ok: true, text: "Verified fixture response" };
    },
  });
  assert(result.ok);
  assert.equal(calls, 1);
  assert.equal(receipts.at(-1)?.outcome, "completed");
});

for (const [label, change] of changes) {
  test(`fleet claim rejects ${label} during the final awaited stop read`, async () => {
    const f = fixture("nemotron");
    const receipts: UsageReceipt[] = [];
    let calls = 0;
    let stopReads = 0;
    const result = await executeFleetModelStep(f.sql, "owner", {
      runId: f.queued.run.id, expectedRevision: snapshotRevision(f.queued.ws), freeOnly: true,
    }, {
      stop: async () => {
        if (++stopReads === 2) await updateOwnerWorkspace(f.sql, "owner", ws => ({ workspace: change(ws), result: undefined }));
        return "off";
      },
      record: async (_sql, _owner, row) => { receipts.push(row); },
      call: async (_owner, _provider, _prompt, dispatch) => {
        calls++; dispatch(); return { ok: true, text: "Unexpected synthetic response" };
      },
    });
    assert(result.ok);
    assert.equal(calls, 0);
    assert.equal(receipts.length, 2);
    assert.equal(receipts[0].operationId, receipts[1].operationId);
    assert.equal(receipts.at(-1)?.outcome, "rejected_before_dispatch");
    assert.equal(receipts.at(-1)?.dispatched, false);
    assert.equal(f.read().runs[0].modelOperation, undefined);
    if (label === "pause") assert.equal(f.read().runs[0].state, "paused");
    if (label === "cancel") assert.equal(f.read().runs[0].state, "canceled");
  });
}

test("fleet claim permits an unrelated project note added during the final stop read", async () => {
  const f = fixture("nemotron");
  let stopReads = 0;
  let calls = 0;
  const receipts: UsageReceipt[] = [];
  const result = await executeFleetModelStep(f.sql, "owner", {
    runId: f.queued.run.id, expectedRevision: snapshotRevision(f.queued.ws), freeOnly: true,
  }, {
    stop: async () => {
      if (++stopReads === 2) await updateOwnerWorkspace(f.sql, "owner", ws => ({
        workspace: addMemory(ws, { scope: "project", projectId: "other-project", chatId: null, text: "Unrelated fixture", source: "fixture" }),
        result: undefined,
      }));
      return "off";
    },
    record: async (_sql, _owner, row) => { receipts.push(row); },
    call: async (_owner, _provider, prompt, dispatch) => {
      assert.match(prompt, /Synthetic private note/);
      assert.doesNotMatch(prompt, /Unrelated fixture/);
      calls++; dispatch(); return { ok: true, text: "Verified fixture response" };
    },
  });
  assert(result.ok);
  assert.equal(calls, 1);
  assert.equal(receipts.at(-1)?.outcome, "completed");
});

for (const stopFailure of ["on", "unknown", "throw"] as const) {
  test(`fleet claim refuses final stop read ${stopFailure}`, async () => {
    const f = fixture("nemotron");
    let stopReads = 0;
    let calls = 0;
    const receipts: UsageReceipt[] = [];
    const result = await executeFleetModelStep(f.sql, "owner", {
      runId: f.queued.run.id, expectedRevision: snapshotRevision(f.queued.ws), freeOnly: true,
    }, {
      stop: async () => {
        if (++stopReads !== 2) return "off";
        if (stopFailure === "throw") throw new Error("Synthetic stop read failure");
        return stopFailure;
      },
      record: async (_sql, _owner, row) => { receipts.push(row); },
      call: async () => { calls++; return { ok: true, text: "Unexpected response" }; },
    });
    assert(result.ok);
    assert.equal(calls, 0);
    assert.equal(receipts.length, 2);
    assert.equal(receipts[0].operationId, receipts[1].operationId);
    assert.equal(receipts.at(-1)?.outcome, "rejected_before_dispatch");
    assert.equal(receipts.at(-1)?.dispatched, false);
    assert.equal(f.read().runs[0].modelOperation, undefined);
  });
}

for (const [label, text, dispatched] of [
  ["empty dispatched", "", true],
  ["whitespace dispatched", " \n\t ", true],
  ["empty unsent", "", false],
  ["whitespace unsent", "\n", false],
] as const) {
  test(`fleet receipt rejects ${label} success without usable assistant text`, async () => {
    const f = fixture("nemotron");
    const receipts: UsageReceipt[] = [];
    let calls = 0;
    const result = await executeFleetModelStep(f.sql, "owner", {
      runId: f.queued.run.id, expectedRevision: snapshotRevision(f.queued.ws), freeOnly: true,
    }, {
      stop: async () => "off",
      record: async (_sql, _owner, row) => { receipts.push(row); },
      call: async (_owner, _provider, _prompt, dispatch) => {
        calls++;
        if (dispatched) dispatch();
        return { ok: true, text, requestId: "fixture-request", model: "fixture-model" };
      },
    });
    assert(result.ok);
    assert.equal(calls, 1);
    assert.equal(receipts.length, 2);
    assert.equal(receipts[0].operationId, receipts[1].operationId);
    assert.equal(receipts[1].outcome, dispatched ? "unconfirmed" : "rejected_before_dispatch");
    assert.equal(receipts[1].dispatched, dispatched);
    assert.equal(receipts[1].requestId, "fixture-request");
    assert.equal(receipts[1].model, "fixture-model");
    assert.doesNotMatch(result.message, /returned one agent answer/);
    const run = f.read().runs[0];
    assert.equal(run.step, f.queued.run.step);
    assert.equal(run.stepResults?.length ?? 0, 0);
    assert.equal(run.modelOperation?.state, dispatched ? "uncertain" : undefined);
  });
}
