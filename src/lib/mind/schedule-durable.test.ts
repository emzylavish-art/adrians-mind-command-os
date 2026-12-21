import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import type { Sql } from "../db.ts";
import { addAgentFromTemplate, addSchedule, enqueueRun, type AgentRun, type ScheduleJob } from "./fleet.ts";
import { updateSharedHalt } from "./halt.server.ts";
import { handleScheduleTick } from "./schedule-tick.server.ts";
import { readSnapshot } from "./store.ts";
import { runLocalSchedulePass } from "./worker-pass.ts";
import { emptyWorkspace, normalizeWorkspace } from "./workspace.ts";

function sqlAdapter(db: PGlite | Transaction): Sql {
  const query: Sql["query"] = async function <T>(text: string, params?: unknown[]) {
    return (await db.query<T>(text, params)).rows;
  };
  const sql = (async <T>(strings: TemplateStringsArray, ...params: unknown[]) =>
    query<T>(strings.reduce((text, part, i) => text + (i ? "$" + i : "") + part, ""), params)) as Sql;
  sql.query = query;
  if (db instanceof PGlite) sql.transaction = (fn) => db.transaction(tx => fn(sqlAdapter(tx)));
  return sql;
}

test("two hosted scheduler requests commit a single occurrence and honor a stop committed after preflight", async () => {
  const db = await PGlite.create();
  try {
    for (const name of ["0002_mind.sql", "0003_fleet.sql", "0020_c1_device_coordination.sql"]) {
      await db.exec(await readFile(new URL("../../../migrations/" + name, import.meta.url), "utf8"));
    }
    const sql = sqlAdapter(db);
    const now = "2026-11-28T12:00:00Z";
    const made = addAgentFromTemplate(emptyWorkspace(), "Documents", now);
    if (!made.ok) throw new Error(made.error);
    made.agent.tools = ["list_projects"];
    const saved = addSchedule(made.ws, "Local document list", made.agent.id, 60, now);
    if (!saved.ok) throw new Error(saved.error);
    saved.ws.schedules[0].executionTarget = "hosted-worker";
    for (const owner of ["active-owner", "stopped-owner"]) {
      await sql.query("insert into mind_snapshot (user_id,payload) values ($1,$2::jsonb)", [owner, JSON.stringify(saved.ws)]);
    }
    const token = "ephemeral-scheduler-fixture-token-2026";
    let stopped = false;
    const pass = (worker: string, at: string) => handleScheduleTick(
      new Request("http://localhost/api/mind/schedules/tick", { method: "POST", headers: { authorization: "Bearer " + token } }),
      { token, pass: () => runLocalSchedulePass(sql, at, worker, async owner => {
        if (owner === "stopped-owner" && !stopped) {
          stopped = true;
          await updateSharedHalt(sql, owner, true);
        }
        return "off";
      }, "hosted-worker") },
    );
    const first = await pass("first", now);
    assert.equal(first.status, 200);
    const next = await Promise.all([pass("second", "2026-11-28T12:00:30Z"), pass("third", "2026-11-28T12:00:30Z")]);
    assert.ok(next.every(result => result.status === 200));
    const sums = await Promise.all(next.map(result => result.json()));
    assert.equal(sums.reduce((total, result) => total + result.summary.ran, 0), 1);
    const current = normalizeWorkspace(await readSnapshot(sql, "active-owner"));
    assert.equal(current.runs.filter(run => run.state === "completed" && run.id.startsWith("scheduled:")).length, 1);
    const halted = normalizeWorkspace(await readSnapshot(sql, "stopped-owner"));
    assert.equal(halted.halted, true);
    assert.equal(halted.schedules[0].enabled, false);
    assert.equal(halted.runs.length, 0);
  } finally { await db.close(); }
});

test("V-002 hosted and local workers share legacy identity, preserve foreign leases and isolate owners", async () => {
  const db = await PGlite.create();
  try {
    for (const name of ["0002_mind.sql", "0003_fleet.sql", "0020_c1_device_coordination.sql"]) {
      await db.exec(await readFile(new URL("../../../migrations/" + name, import.meta.url), "utf8"));
    }
    const sql = sqlAdapter(db);
    const now = "2026-11-30T12:00:00.000Z";
    const made = addAgentFromTemplate(emptyWorkspace(), "Documents", now);
    if (!made.ok) throw new Error(made.error);
    made.agent.tools = ["list_projects"];
    const saved = addSchedule(made.ws, "Local list", made.agent.id, 60, now);
    if (!saved.ok) throw new Error(saved.error);
    const seed = enqueueRun(saved.ws, made.agent.id, "List projects", now, null, 0, "legacy-explicit");
    if (!seed.ok) throw new Error(seed.error);
    const job = (id: string, executionTarget: NonNullable<ScheduleJob["executionTarget"]>, extra: Partial<ScheduleJob> = {}): ScheduleJob =>
      ({ ...saved.ws.schedules[0]!, id, executionTarget, enabled: false, ...extra });
    const run = (id: string, extra: Partial<AgentRun> = {}): AgentRun => ({ ...seed.run, id, ...extra });
    const explicit = run("legacy-explicit", { scheduleId: "hosted-explicit" });
    const receipt = run("legacy-receipt");
    const foreign = run("scheduled:hosted-explicit:" + now, {
      scheduleId: "local", workerId: "fixture-hosted", leaseUntil: "2026-11-30T12:01:00.000Z",
    });
    const manual = run("manual");
    const malformed = run("scheduled:hosted-explicit:not-a-date");
    const ambiguous = run("ambiguous");
    const snapshot = { ...saved.ws, runs: [explicit, receipt, foreign, manual, malformed, ambiguous], schedules: [
      job("hosted-explicit", "hosted-worker"),
      job("hosted-receipt", "hosted-worker", { lastQueuedRunId: receipt.id }),
      job("local", "local-worker"),
      job("ambiguous-a", "hosted-worker", { lastQueuedRunId: ambiguous.id }),
      job("ambiguous-b", "hosted-worker", { lastQueuedRunId: ambiguous.id }),
    ] };
    for (const owner of ["active-owner", "isolated-owner"]) {
      await sql.query("insert into mind_snapshot (user_id,payload) values ($1,$2::jsonb)", [owner, JSON.stringify(snapshot)]);
    }
    const readStop = async (owner: string) => owner === "isolated-owner" ? "unknown" as const : "off" as const;
    const initial = normalizeWorkspace(await readSnapshot(sql, "active-owner"));
    const readRun = (workspace: ReturnType<typeof emptyWorkspace>, id: string) => workspace.runs.find(item => item.id === id);
    await runLocalSchedulePass(sql, now, "fixture-hosted", readStop, "hosted-worker");
    await runLocalSchedulePass(sql, "2026-11-30T12:00:30.000Z", "fixture-hosted", readStop, "hosted-worker");
    const serialized = normalizeWorkspace(await readSnapshot(sql, "active-owner"));
    assert.equal(readRun(serialized, explicit.id)?.state, "completed");
    assert.equal(readRun(serialized, receipt.id)?.state, "running", "the default per-agent cap admits one live lease at a time");
    await runLocalSchedulePass(sql, "2026-11-30T12:01:00.000Z", "fixture-hosted", readStop, "hosted-worker");
    const hosted = normalizeWorkspace(await readSnapshot(sql, "active-owner"));
    assert.equal(readRun(hosted, explicit.id)?.state, "completed");
    assert.equal(readRun(hosted, receipt.id)?.state, "completed");
    for (const original of [foreign, manual, malformed, ambiguous]) {
      assert.deepEqual(readRun(hosted, original.id), readRun(initial, original.id));
    }
    const isolated = normalizeWorkspace(await readSnapshot(sql, "isolated-owner"));
    assert.deepEqual(isolated.runs, initial.runs);
    await runLocalSchedulePass(sql, "2026-11-30T12:02:00.000Z", "fixture-local", readStop, "local-worker");
    await runLocalSchedulePass(sql, "2026-11-30T12:02:30.000Z", "fixture-local", readStop, "local-worker");
    const local = normalizeWorkspace(await readSnapshot(sql, "active-owner"));
    assert.equal(readRun(local, foreign.id)?.state, "completed");
    assert.equal(local.runs.length, snapshot.runs.length);
    for (const original of [manual, malformed, ambiguous]) {
      assert.deepEqual(readRun(local, original.id), readRun(initial, original.id));
    }
    assert.deepEqual(normalizeWorkspace(await readSnapshot(sql, "isolated-owner")).runs, initial.runs);
  } finally { await db.close(); }
});


test("V-003 WORKER-SUMMARY separates fresh admission decisions, heartbeat and terminal transitions", async () => {
  const db = await PGlite.create();
  try {
    for (const name of ["0002_mind.sql", "0003_fleet.sql", "0020_c1_device_coordination.sql"]) {
      await db.exec(await readFile(new URL("../../../migrations/" + name, import.meta.url), "utf8"));
    }
    const sql = sqlAdapter(db);
    const now = "2026-11-30T12:00:00.000Z";
    const future = "2026-11-30T13:00:00.000Z";
    const made = addAgentFromTemplate(emptyWorkspace(), "Documents", now);
    if (!made.ok) throw new Error(made.error);
    made.agent.tools = ["list_projects"];
    const saved = addSchedule(made.ws, "List projects", made.agent.id, 60, now);
    if (!saved.ok) throw new Error(saved.error);
    const job = { ...saved.ws.schedules[0]!, executionTarget: "hosted-worker" as const, overlapPolicy: "queue" as const, nextRunAt: now };
    const seeded = enqueueRun(saved.ws, made.agent.id, "List projects", now, null, 0, "previous");
    if (!seeded.ok) throw new Error(seeded.error);
    const previous: AgentRun = { ...seeded.run, scheduleId: job.id, state: "failed", error: "Historical failure" };
    const snapshots = [
      ["historical", { ...saved.ws, schedules: [{ ...job, nextRunAt: future, lastError: previous.error, lastExecutionError: previous.error, lastQueuedRunId: previous.id }], runs: [previous] }],
      ["waiting", { ...saved.ws, schedules: [job], runs: [{ ...previous, state: "running", workerId: "foreign", leaseUntil: future }] }],
      ["review", { ...saved.ws, schedules: [job], runs: [{ ...previous, stopDispatchOutcome: "outcome_unknown" }] }],
      ["rejected", { ...saved.ws, schedules: [{ ...job, agentId: "missing-agent" }], runs: [] }],
      ["success", { ...saved.ws, schedules: [job], runs: [] }],
      ["isolated", { ...saved.ws, schedules: [job], runs: [] }],
    ] as const;
    for (const [owner, workspace] of snapshots) {
      await sql.query("insert into mind_snapshot (user_id,payload) values ($1,$2::jsonb)", [owner, JSON.stringify(workspace)]);
    }
    const pass = (at: string) => runLocalSchedulePass(sql, at, "fixture-worker", async owner => owner === "isolated" ? "unknown" : "off", "hosted-worker");
    const first = await pass(now);
    assert.equal(first.failed, 1);
    assert.deepEqual(first.admission, { queued: 1, reconciled: 0, rejected: 1, deferred: 1, review: 1, skipped: 0 });
    const next = "2026-11-30T12:00:30.000Z";
    const second = await pass(next);
    assert.equal(second.failed, 0);
    assert.equal(second.admission?.rejected, 0);
    assert.equal(second.admission?.deferred, 1);
    assert.equal(second.admission?.review, 1);
    assert.equal(first.ran + second.ran, 1);
    const read = async (owner: string) => normalizeWorkspace(await readSnapshot(sql, owner));
    assert.equal((await read("historical")).schedules[0]?.workerHeartbeatAt, next);
    assert.equal((await read("waiting")).runs[0]?.workerId, "foreign");
    assert.equal((await read("review")).runs.length, 1);
    assert.equal((await read("rejected")).schedules[0]?.enabled, false);
    assert.equal((await read("isolated")).runs.length, 0);
    assert.equal((await read("isolated")).schedules[0]?.workerHeartbeatAt, undefined);
  } finally { await db.close(); }
});
