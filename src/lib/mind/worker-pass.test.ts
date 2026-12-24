import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Sql } from "../db.ts";
import { addAgentFromTemplate, addCustomAgent, addSchedule, approveRunAction, claimFleetModelStep, enqueueRun, enqueuePersistentRun, fleetRunCapacity, MAX_ACTIVE_FLEET_RUNS, tickFleet, type ScheduleJob } from "./fleet.ts";
import type { Workspace } from "./types.ts";
import { claimSchedules, runLocalSchedulePass, runWorkerPass, runPersistentAgentPass } from "./worker-pass.ts";
import { emptyWorkspace } from "./workspace.ts";

function job(partial: Partial<ScheduleJob> & Pick<ScheduleJob, "id" | "name" | "nextRunAt">): ScheduleJob {
  return {
    agentId: null,
    intervalMinutes: 60,
    lastRunAt: null,
    enabled: true,
    lastError: "",
    timeZone: "UTC",
    clockHour: null,
    clockMinute: null,
    leaseWorker: null,
    leaseUntil: null,
    lastStatus: "",
    ...partial,
  };
}

function db(initial: { userId: string; ws: Workspace }[]) {
  const snaps = new Map(initial.map((item) => [item.userId, JSON.stringify(item.ws)]));
  const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join(" ");
    if (text.includes("select user_id")) return [...snaps.entries()].map(([user_id, payload]) => ({ user_id, payload }));
    if (text.includes("select payload")) return [{ payload: snaps.get(String(values[0])) }];
    if (text.includes("insert into mind_snapshot") && values.length > 1) snaps.set(String(values[0]), String(values[1]));
    if (text.includes("on conflict (user_id) do nothing") && !snaps.has(String(values[0]))) snaps.set(String(values[0]), "{}");
    return [];
  }) as Sql;
  sql.query = async <T = Record<string, unknown>>(text: string) => (text.includes("select halted from mind_control") ? [{ halted: false }] : []) as T[];
  sql.transaction = async (fn) => fn(sql);
  return { sql, snaps };
}

function withActiveLeases(input: Workspace, count: number, now: string): Workspace {
  let ws = input;
  const leaseUntil = new Date(Date.parse(now) + 5 * 60_000).toISOString();
  for (let index = 0; index < count; index += 1) {
    const added = addCustomAgent(ws, { name: `Occupying agent ${index}`, instructions: "Read projects only.", tools: ["list_projects"], maxConcurrentRuns: 1 }, now);
    if (!added.ok) throw new Error(added.error);
    const queued = enqueueRun(added.ws, added.agent.id, "List projects", now);
    if (!queued.ok) throw new Error(queued.error);
    ws = { ...queued.ws, runs: queued.ws.runs.map(run => run.id === queued.run.id ? {
      ...run, state: "running" as const, workerId: `occupier-${index}`, leaseUntil,
    } : run) };
  }
  return ws;
}

describe("worker pass", () => {
  it("refuses local execution without shared transactions before reading or changing owner state", async () => {
    let reads = 0;
    let stopReads = 0;
    const sql = (async () => { reads++; return []; }) as unknown as Sql;
    sql.query = async () => { reads++; return []; };
    await assert.rejects(runLocalSchedulePass(sql, "2026-04-01T12:00:00.000Z", "unlocked-worker", async () => { stopReads++; return "off"; }), /requires transactional storage/);
    assert.equal(reads, 0);
    assert.equal(stopReads, 0);
  });

  it("persists one due job and does not run another owner or the same job twice", async () => {
    const due = emptyWorkspace();
    due.schedules.push(job({ id: "job-1", name: "Morning", nextRunAt: "2026-04-01T12:00:00.000Z" }));
    const later = emptyWorkspace();
    later.schedules.push(job({ id: "job-2", name: "Later", nextRunAt: "2026-04-02T12:00:00.000Z" }));
    const { sql, snaps } = db([{ userId: "owner-a", ws: due }, { userId: "owner-b", ws: later }]);
    const first = await runWorkerPass(sql, "2026-04-01T12:00:00.000Z", "worker-a", () => ({ ok: true, detail: "Test executor completed the job." }));
    assert.equal(first.ran, 1);
    const savedA = JSON.parse(snaps.get("owner-a") ?? "{}") as Workspace;
    const savedB = JSON.parse(snaps.get("owner-b") ?? "{}") as Workspace;
    assert.equal(savedA.schedules[0]?.nextRunAt, "2026-04-01T13:00:00.000Z");
    assert.equal(savedA.schedules[0]?.lastStatus, "ran");
    assert.equal(savedA.audit[0]?.action, "schedule_ran");
    assert.equal(savedB.schedules[0]?.nextRunAt, "2026-04-02T12:00:00.000Z");
    const second = await runWorkerPass(sql, "2026-04-01T12:00:00.000Z", "worker-b");
    assert.equal(second.ran, 0);
  });

  it("the standalone pass queues and finishes a due local job, leaving unrelated work alone", async () => {
    const now = "2026-04-01T12:00:00.000Z";
    const made = addAgentFromTemplate(emptyWorkspace(), "Documents", now);
    if (!made.ok) throw Error(made.error);
    made.agent.tools = ["list_projects"];
    const manual = enqueueRun(made.ws, made.agent.id, "Manual request", now);
    if (!manual.ok) throw Error(manual.error);
    const scheduled = addSchedule(manual.ws, "Daily list", made.agent.id, 60, now);
    if (!scheduled.ok) throw Error(scheduled.error);
    scheduled.ws.schedules[0].executionTarget = "local-worker";
    const { sql, snaps } = db([{ userId: "fixture", ws: scheduled.ws }]);
    const first = await runLocalSchedulePass(sql, now, "local", async () => "off");
    assert.equal(first.ran, 0);
    const second = await runLocalSchedulePass(sql, "2026-04-01T12:00:30.000Z", "local", async () => "off");
    assert.equal(second.ran, 1);
    const saved = JSON.parse(snaps.get("fixture")!) as Workspace;
    assert.equal(saved.runs.find(run => run.id === manual.run.id)?.state, "queued");
    assert.equal(saved.schedules[0]?.lastStatus, "ran");
  });

  it("scheduled local admission leaves its new run queued when other targets occupy all eight slots", async () => {
    const now = "2026-04-01T12:00:00.000Z";
    const ws = withActiveLeases(emptyWorkspace(), MAX_ACTIVE_FLEET_RUNS, now);
    const added = addCustomAgent(ws, { name: "Scheduled reader", instructions: "Read projects only.", tools: ["list_projects"], maxConcurrentRuns: 1 }, now);
    if (!added.ok) throw new Error(added.error);
    const schedule = addSchedule(added.ws, "Capped schedule", added.agent.id, 60, now);
    if (!schedule.ok) throw new Error(schedule.error);
    schedule.ws.schedules[0] = { ...schedule.ws.schedules[0]!, executionTarget: "local-worker", nextRunAt: now };
    const { sql, snaps } = db([{ userId: "scheduled-cap-owner", ws: schedule.ws }]);

    const result = await runLocalSchedulePass(sql, now, "scheduled-worker", async () => "off");
    assert.equal(result.ran, 0);
    assert.equal(result.admission?.queued, 1);
    const saved = JSON.parse(snaps.get("scheduled-cap-owner")!) as Workspace;
    const queuedRun = saved.runs.find(run => run.id === saved.schedules[0]?.lastQueuedRunId);
    assert.equal(queuedRun?.state, "queued");
    assert.equal(queuedRun?.step, 0);
    assert.deepEqual(fleetRunCapacity(saved, now), { available: false, active: 8, limit: 8 });
  });

  it("claims before running so a second worker skips, and an expired lease can be recovered", () => {
    const due = job({ id: "job-1", name: "Morning", nextRunAt: "2026-04-01T12:00:00.000Z" });
    const first = claimSchedules([due], "2026-04-01T12:00:00.000Z", "worker-a");
    assert.deepEqual(first.claimed, ["job-1"]);
    const second = claimSchedules(first.jobs, "2026-04-01T12:00:30.000Z", "worker-b");
    assert.deepEqual(second.claimed, []);
    assert.deepEqual(second.skipped, ["job-1"]);
    const stale = [{ ...first.jobs[0]!, leaseUntil: "2026-04-01T12:00:00.000Z" }];
    const recovered = claimSchedules(stale, "2026-04-01T12:02:00.000Z", "worker-b");
    assert.deepEqual(recovered.recovered, ["job-1"]);
    assert.deepEqual(recovered.claimed, ["job-1"]);
    const off = claimSchedules([job({ id: "job-3", name: "Off", nextRunAt: "2026-04-01T12:00:00.000Z", enabled: false })], "2026-04-01T12:00:00.000Z", "worker-a");
    assert.equal(off.claimed.length, 0);
  });

  it("marks an unconfigured executor as failed instead of claiming the job ran", async () => {
    const due = emptyWorkspace();
    due.schedules.push(job({ id: "job-no-executor", name: "No executor", nextRunAt: "2026-04-01T12:00:00.000Z" }));
    const { sql, snaps } = db([{ userId: "owner-a", ws: due }]);
    const result = await runWorkerPass(sql, "2026-04-01T12:00:00.000Z", "worker-a");
    assert.equal(result.ran, 0);
    assert.equal(result.failed, 1);
    const saved = JSON.parse(snaps.get("owner-a") ?? "{}") as Workspace;
    assert.equal(saved.schedules[0]?.lastStatus, "failed");
    assert.equal(saved.schedules[0]?.lastError, "No schedule executor is configured. This job was not run.");
    assert.equal(saved.audit[0]?.action, "schedule_failed");
  });

  it("records a failure and does not mark the job completed", async () => {
    const due = emptyWorkspace();
    due.schedules.push(job({ id: "job-1", name: "Morning", nextRunAt: "2026-04-01T12:00:00.000Z" }));
    const { sql, snaps } = db([{ userId: "owner-a", ws: due }]);
    let sawClaim = false;
    const result = await runWorkerPass(sql, "2026-04-01T12:00:00.000Z", "worker-a", () => {
      const saved = JSON.parse(snaps.get("owner-a") ?? "{}") as Workspace;
      sawClaim = saved.schedules[0]?.leaseWorker === "worker-a";
      return { ok: false, detail: "The action failed." };
    });
    assert.equal(sawClaim, true);
    assert.equal(result.failed, 1);
    assert.equal(result.ran, 0);
    const saved = JSON.parse(snaps.get("owner-a") ?? "{}") as Workspace;
    assert.equal(saved.schedules[0]?.lastStatus, "failed");
    assert.equal(saved.schedules[0]?.lastError, "The action failed.");
    assert.equal(saved.audit[0]?.action, "schedule_failed");
    assert.notEqual(saved.schedules[0]?.nextRunAt, "2026-04-01T12:00:00.000Z");
  });
});

it("C5 hosted worker dispatch is explicit, secret-authorized, and bounded", async () => {
  const { handleScheduleTick } = await import("./schedule-tick.server.ts");
  let passes = 0;
  const token = "fixture-only-worker-token-32-characters";
  const pass = async () => { passes++; return { owners: 1, ran: 1, skipped: 0, failed: 0, recovered: 0 }; };
  const noToken = await handleScheduleTick(new Request("https://fixture.example/api/mind/schedules/tick", { method: "POST" }), { token, pass });
  assert.equal(noToken.status, 401);
  assert.equal(passes, 0);
  const cronMissing = await handleScheduleTick(new Request("https://fixture.example/api/mind/schedules/tick", { method: "GET" }), { token, pass });
  assert.equal(cronMissing.status, 401);
  assert.equal(passes, 0);
  const cronConfigured = await handleScheduleTick(new Request("https://fixture.example/api/mind/schedules/tick", { method: "GET", headers: { authorization: `Bearer ${token}` } }), { token, pass });
  assert.equal(cronConfigured.status, 200);
  assert.equal(passes, 1);
  const configured = await handleScheduleTick(new Request("https://fixture.example/api/mind/schedules/tick", { method: "POST", headers: { authorization: `Bearer ${token}` } }), { token, pass });
  assert.equal(configured.status, 200);
  assert.equal(passes, 2);
  const unsupported = await handleScheduleTick(new Request("https://fixture.example/api/mind/schedules/tick", { method: "PUT", headers: { authorization: `Bearer ${token}` } }), { token, pass });
  assert.equal(unsupported.status, 405);
  assert.equal(passes, 2);
});

describe("hosted persistent agent pass", () => {
  it("advances only opted-in hosted runs and checkpoints local progress", async () => {
    const now = "2026-04-01T12:00:00.000Z";
    const made = addAgentFromTemplate(emptyWorkspace(), "Documents", now);
    if (!made.ok) throw Error(made.error);
    made.ws.agents[0]!.tools = ["list_projects"];
    const persistent = enqueuePersistentRun(made.ws, made.agent.id, "List projects", { durationHours: 2, checkInMinutes: 30 }, undefined, now);
    if (!persistent.ok) throw Error(persistent.error);
    const ordinary = enqueueRun(persistent.ws, made.agent.id, "List projects", now);
    if (!ordinary.ok) throw Error(ordinary.error);
    const { sql, snaps } = db([{ userId: "persistent-owner", ws: ordinary.ws }]);
    const result = await runPersistentAgentPass(sql, "2026-04-01T12:00:30.000Z", "hosted-worker", async () => "off");
    assert.equal(result.owners, 1);
    assert.equal(result.ran, 1);
    const saved = JSON.parse(snaps.get("persistent-owner")!) as Workspace;
    const persistentRun = saved.runs.find(run => run.id === persistent.run.id)!;
    const ordinaryRun = saved.runs.find(run => run.id === ordinary.run.id)!;
    assert.ok(persistentRun.step > 0);
    assert.equal(persistentRun.persistent?.lastCheckpointAt, "2026-04-01T12:00:30.000Z");
    assert.equal(persistentRun.workerId, null);
    assert.equal(ordinaryRun.step, 0);
    assert.equal(ordinaryRun.state, "queued");
  });

  it("hosted persistent admission counts nonpersistent runs outside its filtered execution subset", async () => {
    const now = "2026-04-01T12:00:00.000Z";
    const occupied = withActiveLeases(emptyWorkspace(), MAX_ACTIVE_FLEET_RUNS, now);
    const made = addCustomAgent(occupied, { name: "Persistent reader", instructions: "Read projects only.", tools: ["list_projects"], maxConcurrentRuns: 1 }, now);
    if (!made.ok) throw new Error(made.error);
    const persistent = enqueuePersistentRun(made.ws, made.agent.id, "List projects", { durationHours: 1, checkInMinutes: 15 }, undefined, now);
    if (!persistent.ok) throw new Error(persistent.error);
    const { sql, snaps } = db([{ userId: "persistent-cap-owner", ws: persistent.ws }]);
    const at = "2026-04-01T12:00:30.000Z";

    const result = await runPersistentAgentPass(sql, at, "hosted-worker", async () => "off");
    assert.equal(result.ran, 0);
    const saved = JSON.parse(snaps.get("persistent-cap-owner")!) as Workspace;
    const savedRun = saved.runs.find(run => run.id === persistent.run.id)!;
    assert.equal(savedRun.state, "queued");
    assert.equal(savedRun.step, 0);
    assert.deepEqual(fleetRunCapacity(saved, at), { available: false, active: 8, limit: 8 });
  });

  it("pauses at owner check-in and hard duration limits without dispatching a tool", async () => {
    const now = "2026-04-01T12:30:00.000Z";
    const made = addAgentFromTemplate(emptyWorkspace(), "Documents", now);
    if (!made.ok) throw Error(made.error);
    made.ws.agents[0]!.tools = ["list_projects"];
    const persistent = enqueuePersistentRun(made.ws, made.agent.id, "List projects", { durationHours: 1, checkInMinutes: 15 }, undefined, now);
    if (!persistent.ok) throw Error(persistent.error);
    const due = { ...persistent.ws, runs: persistent.ws.runs.map(run => run.id === persistent.run.id ? {
      ...run, persistent: { ...run.persistent!, nextCheckInAt: "2026-04-01T12:29:00.000Z" },
    } : run) };
    const { sql, snaps } = db([{ userId: "checkin-owner", ws: due }]);
    const result = await runPersistentAgentPass(sql, now, "hosted-worker", async () => "off");
    assert.equal(result.checkInsDue, 1);
    const saved = JSON.parse(snaps.get("checkin-owner")!) as Workspace;
    assert.equal(saved.runs[0]?.state, "paused");
    assert.equal(saved.runs[0]?.persistent?.pauseReason, "owner_check_in");
    assert.equal(saved.runs[0]?.step, 0);
  });


  it("never dispatches a model step until the owner grants the exact approval", async () => {
    const now = "2026-04-01T12:00:00.000Z";
    const made = addAgentFromTemplate(emptyWorkspace(), "Personal assistant", now);
    if (!made.ok) throw Error(made.error);
    made.ws.agents[0]!.tools = ["model"];
    made.ws.agents[0]!.chatProvider = "gemini";
    const persistent = enqueuePersistentRun(made.ws, made.agent.id, "Draft a bounded answer", { durationHours: 1, checkInMinutes: 15 }, undefined, now);
    if (!persistent.ok) throw Error(persistent.error);
    const { sql, snaps } = db([{ userId: "model-owner", ws: persistent.ws }]);
    const result = await runPersistentAgentPass(sql, "2026-04-01T12:00:30.000Z", "hosted-worker", async () => "off");
    assert.equal(result.modelsDispatched, 0);
    const saved = JSON.parse(snaps.get("model-owner")!) as Workspace;
    assert.equal(saved.runs[0]?.state, "waiting_approval");
    assert.equal(saved.runs[0]?.pendingApproval?.tool, "model");
    assert.equal(saved.runs[0]?.pendingApproval?.state, "requested");
    assert.equal(saved.runs[0]?.stepResults?.length, 0);
  });

  it("uses the stricter per-agent model-call limit for persistent runs before any claim", async () => {
    const now = "2026-04-01T12:00:00.000Z";
    const made = addAgentFromTemplate(emptyWorkspace(), "Personal assistant", now);
    if (!made.ok) throw Error(made.error);
    made.ws.agents[0]!.tools = ["model"];
    made.ws.agents[0]!.chatProvider = "gemini";
    const persistent = enqueuePersistentRun(made.ws, made.agent.id, "Draft a bounded answer", { durationHours: 1, checkInMinutes: 15, maxModelCalls: 4 }, undefined, now);
    if (!persistent.ok) throw Error(persistent.error);
    const limited = {
      ...persistent.ws,
      agents: persistent.ws.agents.map(agent => agent.id === made.agent.id ? { ...agent, maxModelCalls: 0 } : agent),
    };
    const { sql, snaps } = db([{ userId: "limited-model-owner", ws: limited }]);
    const result = await runPersistentAgentPass(sql, "2026-04-01T12:00:30.000Z", "hosted-worker", async () => "off");
    assert.equal(result.modelsDispatched, 0);
    const saved = JSON.parse(snaps.get("limited-model-owner")!) as Workspace;
    assert.equal(saved.runs[0]?.state, "paused");
    assert.equal(saved.runs[0]?.persistent?.pauseReason, "model_call_limit");
    assert.match(saved.runs[0]?.error ?? "", /model-call limit/);
    assert.equal(saved.runs[0]?.step, 0);
    assert.equal(saved.runs[0]?.modelOperation, undefined);
  });

  it("checkpoints an unresolved model claim as one reserved persistent-run slot without replay", async () => {
    const now = "2026-04-01T12:00:00.000Z";
    const made = addAgentFromTemplate(emptyWorkspace(), "Personal assistant", now);
    if (!made.ok) throw Error(made.error);
    made.ws.agents[0] = { ...made.agent, tools: ["model"], chatProvider: "openrouter", maxModelCalls: 1 };
    const persistent = enqueuePersistentRun(made.ws, made.agent.id, "Draft a bounded answer", {
      durationHours: 1, checkInMinutes: 15, maxModelCalls: 1,
    }, undefined, now);
    if (!persistent.ok) throw Error(persistent.error);
    const review = tickFleet(persistent.ws, {
      now: "2026-04-01T12:00:30.000Z", workerId: "hosted-review", runtime: "scheduled-local", environment: "hosted-worker",
    });
    const pending = review.runs[0]?.pendingApproval;
    if (!pending) throw Error("The persistent model step did not request owner approval.");
    const approved = approveRunAction(review, persistent.run.id, pending.id, "2026-04-01T12:00:30.000Z");
    const claimed = claimFleetModelStep(approved, persistent.run.id, "claimed-persistent-model", "2026-04-01T12:00:30.000Z");
    if (!claimed.ok) throw Error(claimed.error);
    const { sql, snaps } = db([{ userId: "claimed-model-owner", ws: claimed.ws }]);

    const first = await runPersistentAgentPass(sql, "2026-04-01T12:01:00.000Z", "hosted-worker", async () => "off");
    assert.equal(first.modelsDispatched, 0);
    const savedFirst = JSON.parse(snaps.get("claimed-model-owner")!) as Workspace;
    assert.equal(savedFirst.runs[0]?.state, "waiting_external");
    assert.equal(savedFirst.runs[0]?.persistent?.modelCallsUsed, 1);
    assert.equal(savedFirst.runs[0]?.modelOperation?.state, "claimed");
    assert.equal(savedFirst.runs[0]?.modelOperation?.budgetCounted, true);
    assert.equal(savedFirst.runs[0]?.persistent?.pauseReason, undefined, "an unresolved provider claim stays fenced rather than being mislabeled as a completed-budget pause");

    const second = await runPersistentAgentPass(sql, "2026-04-01T12:02:00.000Z", "hosted-worker", async () => "off");
    assert.equal(second.modelsDispatched, 0);
    const savedSecond = JSON.parse(snaps.get("claimed-model-owner")!) as Workspace;
    assert.equal(savedSecond.runs[0]?.persistent?.modelCallsUsed, 1, "the same unresolved claim is not double-counted on later passes");
    assert.equal(savedSecond.runs[0]?.modelOperation?.state, "claimed");
  });

  it("honors emergency stop and never starts persistent work while halted", async () => {
    const now = "2026-04-01T12:00:00.000Z";
    const made = addAgentFromTemplate(emptyWorkspace(), "Documents", now);
    if (!made.ok) throw Error(made.error);
    made.ws.agents[0]!.tools = ["list_projects"];
    const persistent = enqueuePersistentRun(made.ws, made.agent.id, "List projects", { durationHours: 1, checkInMinutes: 15 }, undefined, now);
    if (!persistent.ok) throw Error(persistent.error);
    const halted = { ...persistent.ws, halted: true };
    const { sql, snaps } = db([{ userId: "halted-owner", ws: halted }]);
    await runPersistentAgentPass(sql, now, "hosted-worker", async () => "off");
    const saved = JSON.parse(snaps.get("halted-owner")!) as Workspace;
    assert.equal(saved.runs[0]?.state, "canceled");
    assert.equal(saved.runs[0]?.step, 0);
  });
});

