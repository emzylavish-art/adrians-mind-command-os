import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Sql } from "../db.ts";
import { addAgentFromTemplate, addSchedule, enqueueRun, enqueuePersistentRun, type ScheduleJob } from "./fleet.ts";
import type { Workspace } from "./types.ts";
import { claimSchedules, mapWithConcurrency, runLocalSchedulePass, runWorkerPass, runPersistentAgentPass, scheduleModelReviewDue, WORKER_OWNER_IO_CONCURRENCY } from "./worker-pass.ts";
import { emptyScheduleDiscovery } from "./schedule-intelligence.ts";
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

function db(initial: { userId: string; ws: Workspace }[], memoryPolicy: "active" | "suspended" | "unavailable" = "active") {
  const snaps = new Map(initial.map((item) => [item.userId, JSON.stringify(item.ws)]));
  let memoryPolicyReads = 0;
  const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join(" ");
    if (text.includes("from mind_memory_policy")) {
      memoryPolicyReads++;
      if (memoryPolicy === "unavailable") throw new Error("fixture storage unavailable");
      if (memoryPolicy === "suspended") return [{ suspended: true, revision: 1, updated_at: "2026-12-12T11:00:00.000Z" }];
      return [];
    }
    if (text.includes("select user_id")) return [...snaps.entries()].map(([user_id, payload]) => ({ user_id, payload }));
    if (text.includes("select payload")) return [{ payload: snaps.get(String(values[0])) }];
    if (text.includes("insert into mind_snapshot") && values.length > 1) snaps.set(String(values[0]), String(values[1]));
    if (text.includes("on conflict (user_id) do nothing") && !snaps.has(String(values[0]))) snaps.set(String(values[0]), "{}");
    return [];
  }) as Sql;
  sql.query = async <T = Record<string, unknown>>(query: string): Promise<T[]> =>
    (query.includes("select halted from mind_control") ? [{ halted: false }] : []) as T[];
  sql.transaction = async (fn) => fn(sql);
  return { sql, snaps, get memoryPolicyReads() { return memoryPolicyReads; } };
}

function scheduleReviewWorkspace(): Workspace {
  const workspace = emptyWorkspace();
  const at = "2026-12-12T12:00:00.000Z";
  const chatId = "schedule-review-chat";
  const messageId = "schedule-review-message";
  workspace.chats.push({
    id: chatId, title: "Dentist", memory: "off", temporary: false, autonomy: "ask", projectId: null,
    messages: [{ id: messageId, role: "user", content: "Tomorrow I must call the dentist to confirm my appointment.", at }],
    retrievalLog: [],
  });
  const state = emptyScheduleDiscovery();
  state.settings = { ...state.settings, scope: "all", modelAssisted: true, localOnly: true };
  state.index = [{ chatId, messageId, projectId: null, messageAt: at, contentHash: "a".repeat(64), indexedAt: at }];
  workspace.scheduleDiscovery = state;
  return workspace;
}

describe("worker pass", () => {
  it("honors the selected semantic review interval and separate failure cooldown", () => {
    const state = emptyScheduleDiscovery();
    state.settings.reviewIntervalMinutes = 180;
    state.modelStatus = "ready";
    state.modelReviewedAt = "2026-12-13T09:00:00.000Z";
    assert.equal(scheduleModelReviewDue(state, "2026-12-13T11:59:59.999Z"), false);
    assert.equal(scheduleModelReviewDue(state, "2026-12-13T12:00:00.000Z"), true);

    state.modelStatus = "error";
    state.modelReviewedAt = "2026-12-13T09:00:00.000Z";
    assert.equal(scheduleModelReviewDue(state, "2026-12-13T09:14:59.999Z"), false);
    assert.equal(scheduleModelReviewDue(state, "2026-12-13T09:15:00.000Z"), true);
    state.modelReviewedAt = null;
    assert.equal(scheduleModelReviewDue(state, "2026-12-13T09:00:00.000Z"), true);
  });

  it("scheduled model review fails closed on suspended or unavailable owner memory policy before HTTP dispatch", async () => {
    const originalFetch = globalThis.fetch;
    const originalUrl = process.env.LOCAL_MODEL_URL;
    const originalModel = process.env.OLLAMA_MODEL;
    let fetchCalls = 0;
    globalThis.fetch = (async () => { fetchCalls++; return new Response("{}", { status: 503 }); }) as typeof fetch;
    process.env.LOCAL_MODEL_URL = "http://127.0.0.1:11434/api/generate";
    process.env.OLLAMA_MODEL = "adrian-local-fixture";
    try {
      for (const policy of ["suspended", "unavailable"] as const) {
        const store = db([{ userId: "schedule-owner", ws: scheduleReviewWorkspace() }], policy);
        const result = await runLocalSchedulePass(store.sql, "2026-12-12T12:00:00.000Z", "review-worker", async () => "off");
        assert.equal(result.modelReviewsAttempted, 1, "the eligible review reaches its final authorization boundary");
        assert.equal(store.memoryPolicyReads, 1);
        assert.equal(fetchCalls, 0, "saved conversation excerpts must not reach the provider when privacy is suspended or unreadable");
      }
    } finally {
      globalThis.fetch = originalFetch;
      if (originalUrl === undefined) delete process.env.LOCAL_MODEL_URL; else process.env.LOCAL_MODEL_URL = originalUrl;
      if (originalModel === undefined) delete process.env.OLLAMA_MODEL; else process.env.OLLAMA_MODEL = originalModel;
    }
  });

  it("stops model-assisted review when the owner-configured persistence window expires", () => {
    const state = emptyScheduleDiscovery();
    state.settings.scope = "all_non_archived";
    state.settings.modelAssisted = true;
    state.settings.expiresAt = "2026-12-13T10:00:00.000Z";
    state.modelStatus = "ready";
    state.modelReviewedAt = null;
    assert.equal(scheduleModelReviewDue(state, "2026-12-13T09:59:59.999Z"), true);
    assert.equal(scheduleModelReviewDue(state, "2026-12-13T10:00:00.000Z"), false);
    assert.equal(scheduleModelReviewDue(state, "2026-12-13T10:15:00.000Z"), false);
    assert.equal(scheduleModelReviewDue(state, "invalid-clock"), false, "invalid worker clocks fail closed");
  });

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

  it("hosted worker checks a bounded opted-in source and persists only metadata", async () => {
    const ws = emptyWorkspace();
    ws.skillSources = [{
      id: "example/skills:agent/SKILL.md", repository: "example/skills", path: "agent/SKILL.md",
      importedCommit: "", autoCheck: true, draftId: null, latestCommit: null, latestLicense: null,
      latestSourceUrl: null, latestContentHash: null, pendingMarkdown: null, latestTitle: null, latestSummary: null,
      lastCheckedAt: null, status: "unchecked", lastError: "",
    }];
    const { sql, snaps } = db([{ userId: "skill-owner", ws }]);
    let calls = 0;
    const refresh = async (watches: readonly import("./types.ts").SkillSourceWatch[], now: string) => {
      calls++;
      return {
        checked: 1,
        watches: watches.map(watch => ({
          ...watch, latestCommit: "a".repeat(40), latestLicense: "MIT",
          latestSourceUrl: "https://github.com/example/skills/blob/" + "a".repeat(40) + "/agent/SKILL.md",
          latestContentHash: "b".repeat(64), latestTitle: "safe-skill",
          latestSummary: "Reviewed update available.", lastCheckedAt: now,
          status: "update_available" as const, lastError: "",
        })),
      };
    };
    const result = await runLocalSchedulePass(sql, "2026-12-12T12:00:00.000Z", "hosted", async () => "off", "hosted-worker", refresh);
    const saved = JSON.parse(snaps.get("skill-owner") ?? "{}") as Workspace;
    assert.equal(calls, 1);
    assert.equal(result.skillSourcesChecked, 1);
    assert.equal(saved.skillSources?.[0]?.status, "update_available");
    assert.equal(saved.skillSources?.[0]?.importedCommit, "");
    assert.equal(saved.skillSources?.[0]?.latestCommit, "a".repeat(40));
    assert.equal("markdown" in (saved.skillSources?.[0] ?? {}), false);
  });

  it("hosted worker respects automatic source opt-out and the emergency stop", async () => {
    const optedOut = emptyWorkspace();
    const optedOutSource: import("./types.ts").SkillSourceWatch = {
      id: "example/skills:agent/SKILL.md", repository: "example/skills", path: "agent/SKILL.md",
      importedCommit: "", autoCheck: false, draftId: null, latestCommit: null, latestLicense: null,
      latestSourceUrl: null, latestContentHash: null, pendingMarkdown: null, latestTitle: null, latestSummary: null,
      lastCheckedAt: null, status: "unchecked", lastError: "",
    };
    optedOut.skillSources = [optedOutSource];
    const first = db([{ userId: "opted-out", ws: optedOut }]);
    let calls = 0;
    const refresh = async (watches: readonly import("./types.ts").SkillSourceWatch[]) => { calls++; return { watches: [...watches], checked: watches.length }; };
    const noCheck = await runLocalSchedulePass(first.sql, "2026-12-12T12:00:00.000Z", "hosted", async () => "off", "hosted-worker", refresh);
    assert.equal(noCheck.skillSourcesChecked, 0);
    assert.equal(calls, 0);

    const optedIn = emptyWorkspace();
    optedIn.skillSources = [{ ...optedOutSource, autoCheck: true }];
    const second = db([{ userId: "stopped", ws: optedIn }]);
    const stopped = await runLocalSchedulePass(second.sql, "2026-12-12T12:00:00.000Z", "hosted", async () => "on", "hosted-worker", refresh);
    assert.equal(stopped.skillSourcesChecked, 0);
    assert.equal(calls, 0);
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


describe("bounded worker database fan-out", () => {
  it("limits concurrent owner I/O while preserving result order", async () => {
    let active = 0;
    let peak = 0;
    const items = Array.from({ length: 17 }, (_, index) => index);
    const results = await mapWithConcurrency(items, WORKER_OWNER_IO_CONCURRENCY, async (item) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise(resolve => setImmediate(resolve));
      active -= 1;
      return item * 2;
    });
    assert.equal(peak, WORKER_OWNER_IO_CONCURRENCY);
    assert.deepEqual(results, items.map(item => item * 2));
    assert.equal(active, 0);
  });

  it("rejects invalid concurrency limits before starting any work", async () => {
    let calls = 0;
    await assert.rejects(mapWithConcurrency([1, 2], 0, async item => {
      calls += 1;
      return item;
    }), /positive integer/);
    assert.equal(calls, 0);
  });

  it("stops scheduling new owner work after a mapper failure", async () => {
    let calls = 0;
    await assert.rejects(mapWithConcurrency([0, 1, 2, 3, 4], 2, async item => {
      calls += 1;
      if (item === 0) throw new Error("database unavailable");
      await new Promise(resolve => setImmediate(resolve));
      return item;
    }), /database unavailable/);
    assert.ok(calls <= 3, `expected bounded in-flight work, saw ${calls} mapper calls`);
  });
});
