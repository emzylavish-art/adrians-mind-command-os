import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addAgentFromTemplate,
  assignDelegation,
  claimFleetModelStep,
  completeFleetModelStep,
  addConnection,
  addCustomAgent,
  editBot,
  readFleet,
  addMailbox,
  addSchedule,
  addReminderSchedule,
  approveRunAction,
  buildTaskPlan,
  canTransition,
  cancelRun,
  delegationGoals,
  deployAgent,
  enqueueRun,
  enqueuePersistentRun,
  resumeRun,
  gmailConnectAttempt,
  haltFleet,
  pauseRun,
  runDueSchedules,
  tickFleet,
  togglePin,
  toolCatalog,
} from "./fleet.ts";
import { paletteHits } from "./palette.ts";
import { emptyWorkspace, normalizeWorkspace } from "./workspace.ts";

const NOW = "2026-04-01T12:00:00.000Z";
const LATER = "2026-04-01T12:00:31.000Z";

function started(template = "Personal assistant", goal = "pier") {
  const made = addAgentFromTemplate(emptyWorkspace(), template, NOW);
  if (!made.ok) throw new Error("template failed");
  const queued = enqueueRun(made.ws, made.agent.id, goal, NOW);
  if (!queued.ok) throw new Error("queue failed");
  return queued.ws;
}

function tick(ws: ReturnType<typeof emptyWorkspace>, now = LATER, extra: Partial<Parameters<typeof tickFleet>[1]> = {}) {
  return tickFleet(ws, { now, workerId: "test-worker", ...extra });
}

describe("local agent worker", () => {
  it("runs a local read and finishes from that result", () => {
    let ws = started();
    ws.projects.push({ id: "p1", name: "Lake", description: "", createdAt: NOW });
    ws = tick(ws);
    ws = tick(ws, "2026-04-01T12:01:00.000Z");
    ws = tick(ws, "2026-04-01T12:02:00.000Z");
    ws = tick(ws, "2026-04-01T12:03:00.000Z");
    const run = ws.runs.find((item) => !item.parentId);
    assert.equal(run?.state, "completed");
    assert.match(run?.result ?? "", /Lake|No projects|No chats|No matching notes/);
    assert.equal(ws.runEvents.some((item) => item.kind === "tool_result"), true);
  });

  it("does not call search or invent a citation when no provider is passed", () => {
    let ws = started("Research", "pier");
    ws = tick(ws);
    ws = approveRunAction(ws, ws.runs[0]!.id, ws.runs[0]!.pendingApproval!.id, LATER);
    ws = tick(ws);
    ws = tick(ws, "2026-04-01T12:01:00.000Z");
    ws = approveRunAction(ws, ws.runs[0]!.id, ws.runs[0]!.pendingApproval!.id, "2026-04-01T12:01:00.000Z");
    ws = tick(ws, "2026-04-01T12:01:00.000Z");
    const run = ws.runs[0];
    assert.equal(run?.state, "waiting_external");
    assert.match(run?.error ?? "", /no citations/i);
    assert.equal(JSON.stringify(ws).includes("https://"), false);
  });

  it("asks before a browser open and does not open a page without a driver", () => {
    let ws = started("Browser operator", "https://example.com/pier");
    ws = tick(ws);
    assert.equal(ws.runs[0]?.state, "waiting_approval");
    assert.equal(ws.browserSessions.length, 0);
    ws = approveRunAction(ws, ws.runs[0]!.id, ws.runs[0]!.pendingApproval!.id, LATER);
    ws = tick(ws, "2026-04-01T12:01:00.000Z", {
      browser: () => ({ ok: true, title: "Pier", excerpt: "Water is low." }),
    });
    assert.equal(ws.browserSessions[0]?.title, "Pier");
    assert.match(ws.browserSessions[0]?.excerpt ?? "", /Water is low/);
  });

  it("does not read or send Gmail without a connected mailbox", () => {
    const attempt = gmailConnectAttempt();
    assert.match(attempt.error, /not configured/);
    let ws = emptyWorkspace();
    for (let index = 0; index < 60; index += 1) {
      const added = addMailbox(ws, `Box ${index}`, `owner${index}@example.com`);
      assert.equal(added.ok, true);
      if (added.ok) ws = added.ws;
    }
    assert.equal(ws.mailboxes.length, 60);
    assert.equal(ws.mailboxes.every((item) => item.status === "not_connected"), true);
    const made = addAgentFromTemplate(ws, "Email", NOW);
    assert.equal(made.ok, true);
    if (!made.ok) return;
    made.ws.agents[0] = { ...made.ws.agents[0]!, tools: ["gmail_send"] };
    const queued = enqueueRun(made.ws, made.ws.agents[0]!.id, "Send the note", NOW);
    assert.equal(queued.ok, true);
    if (!queued.ok) return;
    let next = tick(queued.ws);
    assert.equal(next.runs[0]?.state, "waiting_approval");
    next = approveRunAction(next, next.runs[0]!.id, next.runs[0]!.pendingApproval!.id, LATER);
    next = tick(next, "2026-04-01T12:01:00.000Z");
    assert.equal(next.runs[0]?.state, "waiting_external");
    assert.match(next.runs[0]?.error ?? "", /Nothing was read or sent/);
    assert.equal(next.mailboxes.length, 60);
  });

  it("keeps a hosted deployment from looking ready", () => {
    const made = addAgentFromTemplate(emptyWorkspace(), "Coding", NOW);
    assert.equal(made.ok, true);
    if (!made.ok) return;
    const local = deployAgent(made.ws, made.agent.id, "local-worker", NOW);
    const hosted = deployAgent(made.ws, made.agent.id, "hosted-worker", NOW);
    assert.equal(local.ok && local.ws.deployments[0]?.state, "local-ready");
    assert.equal(hosted.ok && hosted.ws.deployments[0]?.state, "external-required");
    assert.match(hosted.ok ? hosted.ws.deployments[0]!.error : "", /does not start a remote process/);
  });

  it("cancels work on emergency stop and does not run a paused task", () => {
    let ws = started();
    ws = pauseRun(ws, ws.runs[0]!.id);
    ws = tick(ws);
    assert.equal(ws.runs[0]?.state, "paused");
    ws = { ...ws, halted: true };
    ws = haltFleet(ws, LATER);
    assert.equal(ws.runs[0]?.state, "canceled");
  });

  it("does not steal a live lease from another worker", () => {
    let ws = started();
    ws.runs[0] = { ...ws.runs[0]!, state: "running", workerId: "other", leaseUntil: "2026-04-01T12:05:00.000Z", step: 0 };
    const before = ws.runs[0]!.step;
    ws = tick(ws, LATER);
    assert.equal(ws.runs[0]?.step, before);
    assert.equal(ws.runs[0]?.workerId, "other");
  });

  it("delegates one level and keeps child runs", () => {
    let ws = started("Project manager", "Lake and Dock");
    ws.projects.push({ id: "p", name: "Lake", description: "", createdAt: NOW });
    for (let minute = 1; minute <= 8; minute += 1) {
      ws = tick(ws, `2026-04-01T12:0${minute}:00.000Z`);
    }
    const children = ws.runs.filter((item) => item.parentId);
    assert.equal(children.length, 2);
    assert.equal(children.every((item) => item.depth === 1), true);
  });

  it("queues a due schedule and stores connections without secrets", () => {
    const made = addAgentFromTemplate(emptyWorkspace(), "Documents", NOW);
    assert.equal(made.ok, true);
    if (!made.ok) return;
    const scheduled = addSchedule(made.ws, "Morning notes", made.agent.id, 1440, NOW);
    assert.equal(scheduled.ok, true);
    if (!scheduled.ok) return;
    const ran = runDueSchedules(scheduled.ws, NOW);
    assert.equal(ran.runs.length, 1);
    assert.equal(ran.schedules[0]?.lastError, "");
    const connected = addConnection(ran, "openai", "Work GPT");
    assert.equal(connected.ok, true);
    if (!connected.ok) return;
    assert.equal(connected.ws.connections[0]?.secretStored, false);
    assert.equal(connected.ws.connections[0]?.status, "unconfigured");
    const saved = normalizeWorkspace(connected.ws);
    assert.equal(saved.connections[0]?.label, "Work GPT");
    assert.equal(JSON.stringify(saved).includes("sk-"), false);
  });

  it("does not call a model from the worker", () => {
    const made = addAgentFromTemplate(emptyWorkspace(), "Personal assistant", NOW);
    assert.equal(made.ok, true);
    if (!made.ok) return;
    made.ws.agents[0] = { ...made.ws.agents[0]!, tools: ["model"] };
    const queued = enqueueRun(made.ws, made.ws.agents[0]!.id, "Think", NOW);
    assert.equal(queued.ok, true);
    if (!queued.ok) return;
    let ws = tick(queued.ws);
    ws = approveRunAction(ws, ws.runs[0]!.id, ws.runs[0]!.pendingApproval!.id, LATER);
    ws = tick(ws);
    assert.match(ws.runs[0]?.error ?? "", /does not call a model/);
  });

  it("builds an ordered plan and refuses a finished run going back to running", () => {
    const plan = buildTaskPlan("pier", ["list_projects", "search_notes", "delegate"]);
    assert.deepEqual(plan.map((step) => step.tool), ["list_projects", "search_notes", "delegate"]);
    assert.deepEqual(plan[1]?.dependsOn, ["step-1"]);
    assert.equal(plan.every((step) => step.need === "none"), true);
    assert.equal(canTransition("completed", "running"), false);
    assert.equal(canTransition("paused", "queued"), true);
    let ws = started();
    ws = tick(ws);
    ws = tick(ws, "2026-04-01T12:01:00.000Z");
    ws = tick(ws, "2026-04-01T12:02:00.000Z");
    ws = tick(ws, "2026-04-01T12:03:00.000Z");
    const done = ws.runs.find((item) => !item.parentId);
    assert.equal(done?.state, "completed");
    assert.equal(done?.plan.length, 3);
    const paused = pauseRun(ws, done!.id);
    assert.equal(paused.runs.find((item) => item.id === done!.id)?.state, "completed");
  });

  it("caps delegation at two children and records the plan", () => {
    assert.equal(delegationGoals("Lake and Dock and Pier").length, 2);
    let ws = started("Project manager", "Lake and Dock and Pier");
    ws = tick(ws);
    ws = tick(ws, "2026-04-01T12:01:00.000Z");
    const parent = ws.runs.find((item) => !item.parentId);
    assert.equal(ws.runs.filter((item) => item.parentId).length, 2);
    assert.equal(ws.runEvents.some((item) => item.kind === "plan_generated" && item.runId === parent?.id), true);
    assert.equal(JSON.stringify(ws).includes("https://"), false);
  });

  it("pins a chat in the workspace snapshot and removes it on the second toggle", () => {
    let ws = emptyWorkspace();
    ws.chats.push({ id: "c1", title: "Pier", memory: "off", temporary: false, autonomy: "ask", projectId: null, messages: [], retrievalLog: [] });
    ws = togglePin(ws, "chat", "c1");
    assert.equal(ws.pins[0]?.ref, "c1");
    const saved = normalizeWorkspace(ws);
    assert.equal(saved.pins[0]?.kind, "chat");
    const cleared = togglePin(saved, "chat", "c1");
    assert.equal(cleared.pins.length, 0);
  });

  it("saves a custom agent only with a name and a real tool", () => {
    const blank = addCustomAgent(emptyWorkspace(), { name: " ", instructions: "x", tools: ["list_projects"] }, NOW);
    assert.equal(blank.ok, false);
    const made = addCustomAgent(emptyWorkspace(), { name: "Pier notes", instructions: "Read notes only.", tools: ["search_notes", "gmail_send"] }, NOW);
    assert.equal(made.ok, true);
    if (!made.ok) return;
    assert.equal(made.agent.approval, "ask");
    assert.equal(made.agent.tools.includes("gmail_send"), true);
    assert.equal(toolCatalog().find((tool) => tool.id === "gmail_send")?.available, false);
    assert.match(toolCatalog().find((tool) => tool.id === "gmail_read")?.reason ?? "", /does not use a saved Gmail authorization/);
    assert.doesNotMatch(toolCatalog().find((tool) => tool.id === "gmail_send")?.reason ?? "", /No Gmail account is connected/);
    assert.equal(toolCatalog().find((tool) => tool.id === "list_projects")?.available, true);
  });

  it("finds an agent from the command palette without calling a model", () => {
    const made = addAgentFromTemplate(emptyWorkspace(), "Documents", NOW);
    assert.equal(made.ok, true);
    if (!made.ok) return;
    const hits = paletteHits({
      query: "doc",
      projects: [],
      chats: [],
      memories: [],
      files: [],
      agents: made.ws.agents,
      runs: [],
    });
    assert.equal(hits.some((hit) => hit.meta === "Agent" && hit.label === "Documents"), true);
    assert.equal(JSON.stringify(hits).includes("sk-"), false);
  });
});

it("cancels delegated children and preserves the third part of a goal", () => {
  let ws = started("Project manager", "Lake and Dock and Pier");
  ws = tick(ws);
  ws = tick(ws, "2026-04-01T12:01:00.000Z");
  const parent = ws.runs.find(r => !r.parentId)!;
  assert.ok(ws.runs.some(r => r.goal === "Dock and Pier"));
  const canceled = cancelRun(ws, parent.id);
  assert.ok(canceled.runs.every(r => r.state === "canceled"));
  for (const child of ws.runs.filter(r => r.parentId)) ws = cancelRun(ws, child.id);
  ws = tick(ws, "2026-04-01T12:02:00.000Z");
  assert.equal(ws.runs.find(r => r.id === parent.id)?.state, "canceled");
});


describe("C5 pinned fleet contracts", () => {
  it("uses the queued plan after tools are reordered and rejects revoked tools", () => {
    const ws = tick(started());
    ws.agents[0].tools = ["search_notes", "list_projects", "list_chats"];
    const next = tick(ws);
    assert.equal(next.runs[0].step, 2);
    assert.match(next.runEvents[0].detail, /chat|conversation/i);
    ws.agents[0].tools = ["list_projects"];
    const blocked = tick(ws).runs[0];
    assert.equal(blocked.state, "paused");
    assert.equal(blocked.step, ws.runs[0].step);
  });
  it("approval cannot authorize a changed goal, destination or agent revision", () => {
    const waiting = tick(started("Browser operator", "Open https://one.example"));
    const approved = approveRunAction(waiting, waiting.runs[0].id, "browser");
    for (const change of ["goal", "version"] as const) {
      const ws = structuredClone(approved);
      if (change === "goal") ws.runs[0].goal = "Open https://two.example";
      else ws.agents[0].version += 1;
      let calls = 0;
      const result = tick(ws, LATER, { browser: () => { calls++; return { ok: true, title: "x", excerpt: "x" }; } });
      assert.equal(calls, 0);
      assert.equal(result.runs[0].state, "waiting_approval");
    }
  });
  it("delegation preserves its parent plan and selects explicitly assigned specialists", () => {
    const manager = addAgentFromTemplate(emptyWorkspace(), "Project manager", NOW);
    assert.ok(manager.ok);
    manager.agent.tools = ["delegate", "search_notes", "list_projects"];
    const queued = enqueueRun(manager.ws, manager.agent.id, "Delegate a project review and a note lookup", NOW);
    assert.ok(queued.ok);
    let ws = queued.ws;
    const documents = addAgentFromTemplate(ws, "Documents", NOW);
    assert.equal(documents.ok, true);
    if (!documents.ok) return;
    ws = assignDelegation(documents.ws, ws.runs[0].id, 1, documents.agent.id);
    const parentId = ws.runs[0].id;
    const plan = ws.runs[0].plan;
    ws = tick(tick(ws));
    assert.deepEqual(ws.runs.find((run) => run.id === parentId)?.plan, plan);
    const child = ws.runs.find((run) => run.parentId === parentId && run.agentId === documents.agent.id);
    assert.ok(child);
    assert.deepEqual(child.plan.map((step) => step.tool), ["search_notes"]);
    assert.deepEqual(child.approvedActions, []);
    assert.equal(child.execution?.memory, "off");
  });
  it("claims one model call with pinned instructions and rejects mismatched provider results", () => {
    const ws = started();
    ws.agents[0] = { ...ws.agents[0], tools: ["model"], chatProvider: "gemini", instructions: "Fixture distinctive instruction" };
    const queued = enqueueRun(ws, ws.agents[0].id, "A bounded answer", NOW);
    assert.equal(queued.ok, true);
    if (!queued.ok) return;
    const requested = tickFleet(queued.ws, { now: NOW, workerId: "approval-fixture" });
    const pending = requested.runs.find(run => run.id === queued.run.id)?.pendingApproval;
    assert.ok(pending);
    const approved = approveRunAction(requested, queued.run.id, pending!.id, NOW);
    const claim = claimFleetModelStep(approved, queued.run.id, "operation-1", NOW);
    assert.equal(claim.ok, true);
    if (!claim.ok) return;
    assert.equal(claim.request.provider, "gemini");
    assert.equal(claim.request.instructions, "Fixture distinctive instruction");
    assert.equal(claim.request.maxCalls, 1);
    assert.equal(claimFleetModelStep(claim.ws, queued.run.id, "operation-2", NOW).ok, false);
    const wrong = completeFleetModelStep(claim.ws, claim.request, { ok: true, provider: "grok", text: "wrong" }, NOW);
    assert.equal(wrong.runs[0].result, "");
    const right = completeFleetModelStep(claim.ws, claim.request, { ok: true, provider: "gemini", model: "fixture", text: "verified fixture answer" }, NOW);
    assert.equal(right.runs[0].result, "verified fixture answer");
    assert.equal(right.runs[0].step, 1);
  });
});

describe("C5 scheduled occurrences", () => {
  function scheduled() {
    const made = addAgentFromTemplate(emptyWorkspace(), "Coding", NOW);
    if (!made.ok) throw new Error(made.error);
    const scheduled = addSchedule(made.ws, "Hourly", made.agent.id, 60, NOW);
    if (!scheduled.ok) throw new Error(scheduled.error);
    return scheduled.ws;
  }
  it("applies missed run policies with bounded catch-up and deterministic identities", () => {
    const after = "2026-04-01T14:00:00.000Z";
    for (const policy of ["run-once", "skip", "review", "catch-up"] as const) {
      const ws = scheduled(); ws.schedules[0].missedPolicy = policy; ws.schedules[0].overlapPolicy = "queue";
      let next = runDueSchedules(ws, after);
      assert.equal(next.runs.length, policy === "catch-up" || policy === "run-once" ? 1 : 0);
      if (policy === "catch-up") {
        // Serial overlap retains the remaining due cursor, rather than dispatching a burst.
        const expected = Array.from({ length: 3 }, (_, index) => "scheduled:" + ws.schedules[0].id + ":" + new Date(Date.parse(ws.schedules[0].nextRunAt) + index * 3_600_000).toISOString());
        for (let index = 0; index < expected.length; index++) {
          assert.equal(next.runs.length, index + 1);
          assert.ok(next.runs.some(run => run.id === expected[index]));
          const saved = normalizeWorkspace(JSON.parse(JSON.stringify(next)));
          const replay = runDueSchedules(saved, after);
          assert.equal(replay.runs.length, index + 1);
          next = runDueSchedules({ ...replay, runs: replay.runs.map(run => ({ ...run, state: "completed" as const })) }, after);
        }
        assert.deepEqual(next.runs.map(run => run.id).sort(), expected.sort());
        assert.equal(next.schedules[0].nextRunAt, "2026-04-01T15:00:00.000Z");
        assert.equal(next.schedules[0].occurrences?.length, 3);
      }
      assert.equal(new Set(next.runs.map((run) => run.id)).size, next.runs.length);
      if (policy === "review") assert.equal(next.schedules[0].enabled, false);
      if (policy === "skip") assert.equal(next.schedules[0].skippedCount, 3);
    }
  });
  it("does not accumulate unreviewed occurrences by default and allows bounded explicit queueing", () => {
    const ws = runDueSchedules(scheduled(), NOW);
    ws.runs[0].state = "waiting_approval";
    const later = "2026-04-02T12:00:00.000Z";
    assert.equal(runDueSchedules(ws, later).runs.length, 1);
    ws.schedules[0].overlapPolicy = "skip";
    const skipped = runDueSchedules(ws, later);
    assert.equal(skipped.runs.length, 1);
    assert.ok(skipped.schedules[0].skippedCount! > 0);
  });
  it("retains chat destination across queue, completion and repeated worker ticks", () => {
    const ws = scheduled();
    ws.chats = ["A", "B"].map((id) => ({ id, title: id, memory: "off", temporary: false, autonomy: "ask", projectId: null, retrievalLog: [], messages: [] }));
    ws.schedules[0].chatId = "A";
    ws.schedules[0].resultDelivery = "conversation";
    let next = runDueSchedules(ws, NOW);
    assert.equal(next.runs[0].chatId, "A");
    next = tick(tick(next));
    next = tick(next);
    assert.equal(next.chats[0].messages.length, 1);
    assert.equal(next.chats[1].messages.length, 0);
    assert.match(next.chats[0].messages[0].id, /^scheduled-result:/);
  });
});

it("C5 a browser worker does not execute a queued occurrence assigned to another environment", () => {
  const made = addAgentFromTemplate(emptyWorkspace(), "Coding", NOW);
  if (!made.ok) throw Error(made.error);
  const scheduled = addSchedule(made.ws, "Local job", made.agent.id, 60, NOW);
  if (!scheduled.ok) throw Error(scheduled.error);
  scheduled.ws.schedules[0].executionTarget = "local-worker";
  const queued = runDueSchedules(scheduled.ws, NOW, "local-worker");
  const ignored = tickFleet(queued, { now: NOW, workerId: "browser", environment: "browser" });
  assert.equal(ignored.runs[0].step, 0);
  const advanced = tickFleet(ignored, { now: NOW, workerId: "local", environment: "local-worker" });
  assert.equal(advanced.runs[0].step, 1);
});


it("keeps a bot's Telegram username and knowledge links when edited and reloaded", () => {
  const draft = { name: "Research desk", instructions: "", tools: ["list_projects"] as const };
  const result = addCustomAgent(emptyWorkspace(), { ...draft, tools: [...draft.tools], telegramUsername: "@Desk_Bot", knowledgeDocumentIds: ["notes"] });
  assert(result.ok);
  assert.equal(readFleet(result.ws).agents[0]?.telegramUsername, "Desk_Bot");
  const updated = editBot(result.ws, result.agent.id, { ...draft, tools: [...draft.tools], name: "Renamed" });
  assert(updated.ok);
  assert.deepEqual(updated.agent.knowledgeDocumentIds, ["notes"]);
  assert.equal(updated.agent.telegramUsername, "Desk_Bot");
  const invalid = addCustomAgent(emptyWorkspace(), { ...draft, tools: [...draft.tools], telegramUsername: "12345:token" });
  assert.equal(invalid.ok, false);
  const cleared = editBot(updated.ws, updated.agent.id, { ...draft, tools: [...draft.tools], telegramUsername: "" });
  assert(cleared.ok);
  assert.equal(cleared.agent.telegramUsername, "");
});

describe("persistent run policy", () => {
  it("queues an explicitly opted-in hosted task with a fixed deadline, check-in and free-only model ceiling", () => {
    const made = addAgentFromTemplate(emptyWorkspace(), "Documents", NOW);
    assert.ok(made.ok);
    if (!made.ok) return;
    made.ws.agents[0]!.tools = ["list_projects"];
    const queued = enqueuePersistentRun(made.ws, made.agent.id, "List projects", { durationHours: 2, checkInMinutes: 15, maxModelCalls: 2 }, "chat-persistent", NOW);
    assert.equal(queued.ok, true);
    if (!queued.ok) return;
    assert.equal(queued.run.executionTarget, "hosted-worker");
    assert.equal(queued.run.executionRuntime, "scheduled-local");
    assert.equal(queued.run.chatId, "chat-persistent");
    assert.equal(queued.run.persistent?.enabled, true);
    assert.equal(queued.run.persistent?.freeOnly, true);
    assert.equal(queued.run.persistent?.maxModelCalls, 2);
    assert.equal(queued.run.persistent?.deadlineAt, "2026-04-01T14:00:00.000Z");
    assert.equal(queued.run.persistent?.nextCheckInAt, "2026-04-01T12:15:00.000Z");
    const browser = tickFleet(queued.ws, { now: LATER, workerId: "browser", environment: "browser" });
    assert.equal(browser.runs[0]?.step, 0, "browser execution must not steal a hosted persistent task");
    const hosted = tickFleet(queued.ws, { now: LATER, workerId: "hosted", runtime: "scheduled-local", environment: "hosted-worker" });
    assert.ok(hosted.runs[0]!.step > 0 || hosted.runs[0]!.state === "completed");
  });

  it("pauses at owner check-in and only resets the next check-in when the owner resumes", () => {
    const made = addAgentFromTemplate(emptyWorkspace(), "Documents", NOW);
    assert.ok(made.ok);
    if (!made.ok) return;
    made.ws.agents[0]!.tools = ["list_projects"];
    const queued = enqueuePersistentRun(made.ws, made.agent.id, "List projects", { durationHours: 2, checkInMinutes: 15 }, undefined, NOW);
    assert.ok(queued.ok);
    if (!queued.ok) return;
    const paused = { ...queued.ws, runs: queued.ws.runs.map(run => run.id === queued.run.id ? { ...run, state: "paused" as const, persistent: { ...run.persistent!, pauseReason: "owner_check_in" as const } } : run) };
    const resumed = resumeRun(paused, queued.run.id, "2026-04-01T12:20:00.000Z");
    assert.equal(resumed.runs[0]?.state, "queued");
    assert.equal(resumed.runs[0]?.persistent?.pauseReason, undefined);
    assert.equal(resumed.runs[0]?.persistent?.nextCheckInAt, "2026-04-01T12:35:00.000Z");
    assert.equal(resumed.runs[0]?.persistent?.deadlineAt, queued.run.persistent?.deadlineAt, "resume must not extend the original duration cap");
  });

  it("rejects invalid persistent policy values and delegation plans", () => {
    const made = addAgentFromTemplate(emptyWorkspace(), "Documents", NOW);
    assert.ok(made.ok);
    if (!made.ok) return;
    made.ws.agents[0]!.tools = ["list_projects"];
    assert.equal(enqueuePersistentRun(made.ws, made.agent.id, "List projects", { durationHours: 3 as 2, checkInMinutes: 15 }, undefined, NOW).ok, false);
    made.ws.agents[0]!.tools = ["delegate", "list_projects"];
    assert.equal(enqueuePersistentRun(made.ws, made.agent.id, "Delegate a project review", { durationHours: 2, checkInMinutes: 15 }, undefined, NOW).ok, false);
  });
});

describe("approved reminder recurrence", () => {
  it("keeps daily and weekly reminders enabled and advances their next occurrence", () => {
    for (const recurrenceMinutes of [1440, 10_080]) {
      const created = addReminderSchedule(emptyWorkspace(), "Repeat", "2026-04-01T13:00:00.000Z", "UTC", "Reminder body", "suggestion-" + recurrenceMinutes, NOW, recurrenceMinutes);
      assert.equal(created.ok, true);
      if (!created.ok) continue;
      assert.equal(created.job.oneTime, false);
      assert.equal(created.job.intervalMinutes, recurrenceMinutes);
      assert.equal(created.job.clockHour, 13);
      assert.equal(created.job.clockMinute, 0);
      assert.equal(created.job.clockWeekday, recurrenceMinutes === 10_080 ? 3 : null);
      assert.equal(readFleet(created.ws).schedules[0]?.clockWeekday, recurrenceMinutes === 10_080 ? 3 : null);
      const first = runDueSchedules(created.ws, "2026-04-01T13:00:00.000Z", "hosted-worker");
      const recurring = first.schedules.find(job => job.id === created.job.id);
      assert.equal(recurring?.enabled, true);
      assert.equal(recurring?.lastStatus, "ran");
      assert.equal(recurring?.nextRunAt, new Date(Date.parse("2026-04-01T13:00:00.000Z") + recurrenceMinutes * 60_000).toISOString());
      const second = runDueSchedules(first, recurring!.nextRunAt, "hosted-worker");
      const afterSecond = second.schedules.find(job => job.id === created.job.id);
      assert.equal(afterSecond?.enabled, true);
      assert.equal(afterSecond?.occurrences?.length, 2);
      assert.equal(afterSecond?.lastStatus, "ran");
    }
  });

  it("preserves one-time reminder completion and rejects unsupported recurrence", () => {
    const created = addReminderSchedule(emptyWorkspace(), "Once", "2026-04-01T13:00:00.000Z", "UTC", "", "one-time", NOW);
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const completed = runDueSchedules(created.ws, "2026-04-01T13:00:00.000Z", "hosted-worker");
    assert.equal(completed.schedules[0]?.enabled, false);
    assert.equal(completed.schedules[0]?.oneTime, true);
    const invalid = addReminderSchedule(emptyWorkspace(), "Invalid", "2026-04-01T13:00:00.000Z", "UTC", "", undefined, NOW, 4);
    assert.equal(invalid.ok, false);
  });
});


it("creates and persists a weekly reminder using its local weekday and time", () => {
  const selected = "2026-10-25T14:30:00.000Z";
  const created = addReminderSchedule(emptyWorkspace(), "Sunday review", selected, "America/New_York", "Review the week", "weekly-dst", NOW, 10_080);
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.equal(created.job.clockHour, 10);
  assert.equal(created.job.clockMinute, 30);
  assert.equal(created.job.clockWeekday, 0);
  const restored = readFleet(created.ws).schedules[0]!;
  assert.equal(restored.clockWeekday, 0);
  const delivered = runDueSchedules({ ...created.ws, schedules: [restored] }, "2026-11-01T16:00:00.000Z", "hosted-worker");
  const next = delivered.schedules.find(job => job.id === restored.id);
  assert.equal(next?.enabled, true);
  assert.equal(next?.nextRunAt, "2026-11-08T15:30:00.000Z");
});


it("requires explicit opt-in for external reminder delivery", () => {
  const dueAt = "2027-01-31T14:00:00.000Z";
  const inApp = addReminderSchedule(emptyWorkspace(), "In-app", dueAt, "UTC", "", undefined, NOW);
  assert.equal(inApp.ok, true);
  if (!inApp.ok) return;
  assert.equal(inApp.job.notificationMethod, "in_app");
  const email = addReminderSchedule(emptyWorkspace(), "Email", dueAt, "UTC", "", undefined, NOW, 0, [], "once", "email");
  assert.equal(email.ok, true);
  if (!email.ok) return;
  assert.equal(email.job.notificationMethod, "email");
  const push = addReminderSchedule(emptyWorkspace(), "Push", dueAt, "UTC", "", undefined, NOW, 0, [], "once", "push");
  assert.equal(push.ok, true);
  if (!push.ok) return;
  assert.equal(push.job.notificationMethod, "push");
  const both = addReminderSchedule(emptyWorkspace(), "Both", dueAt, "UTC", "", undefined, NOW, 0, [], "once", "both");
  assert.equal(both.ok, true);
  if (!both.ok) return;
  assert.equal(both.job.notificationMethod, "both");
  const invalid = addReminderSchedule(emptyWorkspace(), "Invalid channel", dueAt, "UTC", "", undefined, NOW, 0, [], "once", "sms" as never);
  assert.equal(invalid.ok, false);
});

it("advances monthly and yearly reminders using their local calendar date", () => {
  const monthlyDue = "2027-01-31T14:00:00.000Z"; // 09:00 in New York
  const monthly = addReminderSchedule(emptyWorkspace(), "Month end", monthlyDue, "America/New_York", "", "monthly", NOW, 1440, [], "monthly");
  assert.equal(monthly.ok, true);
  if (!monthly.ok) return;
  assert.equal(monthly.job.clockDayOfMonth, 31);
  assert.equal(monthly.job.clockMonth, null);
  const monthlyRun = runDueSchedules(monthly.ws, monthlyDue, "hosted-worker");
  assert.equal(monthlyRun.schedules[0]?.nextRunAt, "2027-02-28T14:00:00.000Z");

  const yearlyDue = "2026-11-01T05:30:00.000Z"; // first 01:30 in New York on fall-back Sunday
  const yearly = addReminderSchedule(emptyWorkspace(), "Annual review", yearlyDue, "America/New_York", "", "yearly", NOW, 1440, [], "yearly");
  assert.equal(yearly.ok, true);
  if (!yearly.ok) return;
  assert.equal(yearly.job.clockDayOfMonth, 1);
  assert.equal(yearly.job.clockMonth, 11);
  assert.equal(yearly.job.clockHour, 1);
  assert.equal(yearly.job.clockMinute, 30);
  const yearlyRun = runDueSchedules(yearly.ws, yearlyDue, "hosted-worker");
  assert.equal(yearlyRun.schedules[0]?.nextRunAt, "2027-11-01T05:30:00.000Z");
});

it("supports selected weekdays, hourly and custom interval reminders", () => {
  const selected = addReminderSchedule(emptyWorkspace(), "Weekday check", "2026-10-26T14:30:00.000Z", "America/New_York", "", "selected-days", NOW, 10_080, [1, 3, 5]);
  assert.equal(selected.ok, true);
  if (!selected.ok) return;
  assert.deepEqual(selected.job.clockWeekdays, [1, 3, 5]);
  assert.deepEqual(readFleet(selected.ws).schedules[0]?.clockWeekdays, [1, 3, 5]);
  const delivered = runDueSchedules(selected.ws, "2026-10-28T14:45:00.000Z", "hosted-worker");
  assert.equal(delivered.schedules[0]?.nextRunAt, "2026-10-30T14:30:00.000Z");
  const wrongStart = addReminderSchedule(emptyWorkspace(), "Wrong weekday", "2026-10-25T14:30:00.000Z", "America/New_York", "", undefined, NOW, 10_080, [1, 3, 5]);
  assert.equal(wrongStart.ok, false);
  const hourly = addReminderSchedule(emptyWorkspace(), "Hourly", "2026-04-01T13:00:00.000Z", "UTC", "", "hourly", NOW, 60);
  assert.equal(hourly.ok, true);
  if (hourly.ok) {
    const next = runDueSchedules(hourly.ws, "2026-04-01T13:00:00.000Z", "hosted-worker");
    assert.equal(next.schedules[0]?.nextRunAt, "2026-04-01T14:00:00.000Z");
  }
  const custom = addReminderSchedule(emptyWorkspace(), "Custom", "2026-04-01T13:00:00.000Z", "UTC", "", "custom", NOW, 90);
  assert.equal(custom.ok, true);
  if (custom.ok) {
    const next = runDueSchedules(custom.ws, "2026-04-01T13:00:00.000Z", "hosted-worker");
    assert.equal(next.schedules[0]?.nextRunAt, "2026-04-01T14:30:00.000Z");
  }
});


it("creates monthly and yearly reminders with calendar-safe recurrence", () => {
  const monthly = addReminderSchedule(emptyWorkspace(), "Month end", "2026-01-31T15:30:00.000Z", "America/New_York", "", "monthly", "2026-01-01T00:00:00.000Z", 1440, [], "monthly");
  assert.equal(monthly.ok, true);
  if (monthly.ok) {
    assert.equal(monthly.job.clockDayOfMonth, 31);
    assert.equal(monthly.job.clockMonth, null);
    assert.equal(readFleet(monthly.ws).schedules[0]?.clockDayOfMonth, 31);
    const due = runDueSchedules(monthly.ws, "2026-02-28T16:00:00.000Z", "hosted-worker");
    assert.equal(due.schedules[0]?.nextRunAt, "2026-03-31T14:30:00.000Z");
  }
  const yearly = addReminderSchedule(emptyWorkspace(), "Leap day", "2028-02-29T15:30:00.000Z", "America/New_York", "", "yearly", NOW, 1440, [], "yearly");
  assert.equal(yearly.ok, true);
  if (yearly.ok) {
    assert.equal(yearly.job.clockMonth, 2);
    assert.equal(yearly.job.clockDayOfMonth, 29);
    assert.equal(readFleet(yearly.ws).schedules[0]?.clockMonth, 2);
    const due = runDueSchedules(yearly.ws, "2029-02-28T16:00:00.000Z", "hosted-worker");
    assert.equal(due.schedules[0]?.nextRunAt, "2030-02-28T15:30:00.000Z");
  }
});
