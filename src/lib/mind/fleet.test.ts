import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addAgentFromTemplate,
  agentRunCapacity,
  fleetRunCapacity,
  MAX_ACTIVE_FLEET_RUNS,
  assignDelegation,
  claimFleetModelStep,
  completeFleetModelStep,
  modelCallsUsedForRun,
  addConnection,
  addCustomAgent,
  editBot,
  readFleet,
  addMailbox,
  addSchedule,
  approveRunAction,
  buildTaskPlan,
  canTransition,
  cancelRun,
  delegationGoals,
  deployAgent,
  enqueueRun,
  enqueuePersistentRun,
  FLEET_TOOLS,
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
    const parent = ws.runs.find((item) => !item.parentId);
    const children = ws.runs.filter((item) => item.parentId);
    assert.equal(children.length, 2);
    assert.equal(children.every((item) => item.depth === 1), true);
    assert.equal(parent?.state, "completed");
    const delegated = parent?.stepResults?.find((result) => result.tool === "delegate");
    assert.ok(delegated, "the parent advances only after validating complete child evidence");
    assert.match(delegated.text, /list_projects:/, "the aggregate is built from the child's planned step receipt");
  });

  it("enforces a configured one-child fan-out through evidence-based parent aggregation", () => {
    const made = addCustomAgent(emptyWorkspace(), {
      name: "Single-child manager", instructions: "Delegate only within the saved cap.",
      tools: ["list_projects", "delegate"], maxDelegatedChildren: 1,
    }, NOW);
    assert.ok(made.ok);
    if (!made.ok) return;
    const queued = enqueueRun(made.ws, made.agent.id, "Lake and Dock", NOW);
    assert.ok(queued.ok);
    if (!queued.ok) return;

    let ws = queued.ws;
    for (let minute = 1; minute <= 8; minute += 1) {
      ws = tick(ws, new Date(Date.parse(NOW) + minute * 60_000).toISOString());
    }
    const parent = ws.runs.find((item) => !item.parentId);
    const children = ws.runs.filter((item) => item.parentId === parent?.id);
    assert.equal(children.length, 1);
    assert.equal(children[0]?.goal, "Lake and Dock");
    assert.equal(parent?.delegations?.length, 1);
    assert.equal(parent?.state, "completed");
    assert.equal(parent?.verification?.state, "unverified", "bounded evidence does not establish the objective's truth");
    assert.match(parent?.stepResults?.find((result) => result.tool === "delegate")?.text ?? "", /list_projects:/);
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

  it("does not silently truncate goals that select more than eight tool steps", () => {
    const goal = "List projects, list chats, search notes, research web sources, open https://example.com, read emails, send an email, draft a summary, and delegate the review.";
    const made = addCustomAgent(emptyWorkspace(), {
      name: "All capabilities", instructions: "Use only reviewed capabilities", tools: [...FLEET_TOOLS],
    }, NOW);
    assert.equal(made.ok, true);
    if (!made.ok) return;
    const queued = enqueueRun(made.ws, made.agent.id, goal, NOW);
    assert.equal(queued.ok, false, "an over-limit explicit plan must not be queued partially");
    if (!queued.ok) assert.match(queued.error, /at most 8|split/i);
    const generic = enqueueRun(made.ws, made.agent.id, "Do the reviewed task", NOW);
    assert.equal(generic.ok, false, "a generic plan must not silently drop an allowlisted capability either");
    if (!generic.ok) assert.match(generic.error, /at most 8|split/i);

    const plan = buildTaskPlan(goal, [...FLEET_TOOLS]);
    assert.equal(plan.length, FLEET_TOOLS.length, "the planner must expose the full selected sequence instead of hiding the overflow");
    assert.deepEqual(plan.map(step => step.tool), [...FLEET_TOOLS]);

    const atLimitGoal = "List projects, list chats, search notes, research web sources, open https://example.com, read emails, send an email, and draft a summary.";
    const atLimitPlan = buildTaskPlan(atLimitGoal, [...FLEET_TOOLS]);
    assert.equal(atLimitPlan.length, 8);
    assert.deepEqual(atLimitPlan.map(step => step.tool), FLEET_TOOLS.slice(0, 8));
    assert.deepEqual(atLimitPlan[7]?.dependsOn, ["step-7"]);
    const atLimitRun = enqueueRun(made.ws, made.agent.id, atLimitGoal, NOW);
    assert.equal(atLimitRun.ok, true, "the existing eight-step boundary remains queueable");
    if (atLimitRun.ok) assert.equal(atLimitRun.run.plan.length, 8);

    assert.equal(made.ws.runs.length, 0);
    assert.equal(made.ws.runEvents.length, 0);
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

  it("caps delegation at the configured child limit and records the bounded plan", () => {
    assert.deepEqual(delegationGoals("Lake and Dock and Pier"), ["Lake", "Dock and Pier"]);
    assert.deepEqual(delegationGoals("Lake and Dock and Pier", 1), ["Lake and Dock and Pier"]);
    assert.equal(delegationGoals("Lake and Dock and Pier", 0).length, 2, "invalid direct-call limits fall back to the hard maximum");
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
    assert.match(toolCatalog().find((tool) => tool.id === "delegate")?.reason ?? "", /configured child-run limit/);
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
  it("a delegated child cannot create a second delegation level", () => {
    const agent = addCustomAgent(emptyWorkspace(), {
      name: "Bounded manager", instructions: "Delegate once only", tools: ["list_projects", "delegate"],
    }, NOW);
    assert.ok(agent.ok);
    if (!agent.ok) return;
    const child = enqueueRun(agent.ws, agent.agent.id, "Delegate Alpha and Beta", NOW, "parent-run", 1);
    assert.ok(child.ok);
    if (!child.ok) return;
    const result = tick(child.ws);
    assert.equal(result.runs.find(run => run.id === child.run.id)?.state, "failed");
    assert.match(result.runs.find(run => run.id === child.run.id)?.error ?? "", /cannot delegate again/i);
    assert.equal(result.runs.some(run => run.parentId === child.run.id), false);
  });

  it("agent concurrency counts active leases and unresolved dispatches, not queued work", () => {
    let ws = started();
    const agentId = ws.agents[0]!.id;
    const extra = enqueueRun(ws, agentId, "List projects", NOW);
    assert.ok(extra.ok);
    if (!extra.ok) return;
    ws = extra.ws;
    assert.deepEqual(agentRunCapacity(ws, agentId, NOW), { available: true, active: 0, limit: 1 });

    const original = ws.runs.find(run => run.id !== extra.run.id)!;
    const live = { ...original, state: "running" as const, leaseUntil: "2026-04-01T12:01:00.000Z" };
    assert.deepEqual(agentRunCapacity({ ...ws, runs: [live, extra.run] }, agentId, NOW), { available: false, active: 1, limit: 1 });
    const other = addCustomAgent(ws, { name: "Other agent", instructions: "Read only", tools: ["list_projects"] }, NOW);
    assert.ok(other.ok);
    if (other.ok) assert.deepEqual(agentRunCapacity({ agents: other.ws.agents, runs: [live, extra.run] }, other.agent.id, NOW), { available: true, active: 0, limit: 1 });
    const expired = { ...live, leaseUntil: "2026-04-01T11:59:59.000Z" };
    assert.equal(agentRunCapacity({ ...ws, runs: [expired, extra.run] }, agentId, NOW).active, 0);
    const approvalWait = { ...extra.run, id: "approval-wait", state: "waiting_approval" as const };
    const externalWait = { ...extra.run, id: "external-wait", state: "waiting_external" as const };
    assert.equal(agentRunCapacity({ ...ws, runs: [approvalWait, externalWait] }, agentId, NOW).active, 0);
    const cancelLive = { ...live, state: "cancel_requested" as const };
    const cancelExpired = { ...expired, state: "cancel_requested" as const };
    assert.equal(agentRunCapacity({ ...ws, runs: [cancelLive] }, agentId, NOW).active, 1);
    assert.equal(agentRunCapacity({ ...ws, runs: [cancelExpired] }, agentId, NOW).active, 0);
    const leasedDispatch = { ...live, externalOperation: { id: "op-live", stepId: "step-1", state: "dispatching" as const, startedAt: NOW } };
    assert.equal(agentRunCapacity({ ...ws, runs: [leasedDispatch] }, agentId, NOW).active, 1, "a lease and its operation claim share one run slot");

    const unresolvedRuns = [
      { ...extra.run, id: "external-dispatching", externalOperation: { id: "op-1", stepId: "step-1", state: "dispatching" as const, startedAt: NOW } },
      { ...extra.run, id: "external-unknown", externalOperation: { id: "op-2", stepId: "step-1", state: "unknown" as const, startedAt: NOW } },
      { ...extra.run, id: "model-claimed", modelOperation: { id: "op-3", state: "claimed" as const, provider: "gemini" } },
      { ...extra.run, id: "model-uncertain", modelOperation: { id: "op-4", state: "uncertain" as const, provider: "gemini" } },
      { ...extra.run, id: "stop-unknown", stopDispatchOutcome: "outcome_unknown" as const },
    ];
    for (const unresolved of unresolvedRuns) {
      assert.equal(agentRunCapacity({ ...ws, runs: [unresolved] }, agentId, NOW).active, 1, unresolved.id);
    }
    assert.equal(agentRunCapacity(ws, agentId, "invalid-time").available, false);
  });

  it("workspace capacity counts each live lease or unresolved dispatch once and leaves pending work free", () => {
    const ws = started();
    const run = ws.runs[0]!;
    const leasedClaim = {
      ...run, id: "leased-claim", state: "running" as const, leaseUntil: "2026-04-01T12:01:00.000Z",
      externalOperation: { id: "dispatching-op", stepId: run.plan[0]!.id, state: "dispatching" as const, startedAt: NOW },
    };
    const terminalUnknown = {
      ...run, id: "terminal-unknown", state: "canceled" as const,
      modelOperation: { id: "uncertain-op", state: "uncertain" as const, provider: "gemini" },
    };
    const waitingApproval = { ...run, id: "approval-only", state: "waiting_approval" as const };
    const waitingExternal = { ...run, id: "external-wait-only", state: "waiting_external" as const };
    assert.deepEqual(fleetRunCapacity({ runs: [leasedClaim, terminalUnknown, run, waitingApproval, waitingExternal] }, NOW), {
      available: true, active: 2, limit: MAX_ACTIVE_FLEET_RUNS,
    });
    const full = Array.from({ length: MAX_ACTIVE_FLEET_RUNS }, (_, index) => ({
      ...run, id: `full-${index}`, state: "running" as const, leaseUntil: "2026-04-01T12:01:00.000Z",
    }));
    assert.deepEqual(fleetRunCapacity({ runs: full }, NOW), { available: false, active: 8, limit: 8 });
    assert.equal(fleetRunCapacity({ runs: full }, "invalid-time").available, false);
  });

  it("stops same-pass local admissions at eight and keeps excess work queued", () => {
    let ws = emptyWorkspace();
    for (let index = 0; index < MAX_ACTIVE_FLEET_RUNS + 1; index += 1) {
      const added = addCustomAgent(ws, { name: `Capacity agent ${index}`, instructions: "Read workspace projects only.", tools: ["list_projects"], maxConcurrentRuns: 1 }, NOW);
      if (!added.ok) throw new Error(added.error);
      const queued = enqueueRun(added.ws, added.agent.id, "List projects", NOW);
      if (!queued.ok) throw new Error(queued.error);
      ws = queued.ws;
    }
    const at = "2026-04-01T12:00:01.000Z";
    const alreadyActive = new Set(ws.runs.slice(0, MAX_ACTIVE_FLEET_RUNS - 1).map(run => run.id));
    const occupied = {
      ...ws,
      runs: ws.runs.map(run => alreadyActive.has(run.id) ? {
        ...run, state: "running" as const, workerId: "other-worker", leaseUntil: "2026-04-01T12:01:00.000Z",
      } : run),
    };
    assert.equal(occupied.runs.filter(run => run.state === "queued").length, 2);
    const next = tickFleet(occupied, { now: at, workerId: "capacity-worker" });
    assert.deepEqual(fleetRunCapacity(next, at), { available: false, active: 8, limit: 8 });
    assert.equal(next.runs.filter(run => run.state === "running").length, 8);
    assert.equal(next.runs.filter(run => run.state === "queued").length, 1);
    const waiting = next.runs.find(run => run.state === "queued")!;
    assert.equal(waiting.step, 0, "the ninth task stays queued without starting a local step");
  });

  it("a local tick cannot redispatch an uncertain model operation", () => {
    const ws = started();
    const run = ws.runs[0]!;
    ws.runs[0] = { ...run, modelOperation: { id: "uncertain-model", state: "uncertain", provider: "gemini" } };
    let calls = 0;
    const next = tickFleet(ws, { now: LATER, workerId: "local", model: () => {
      calls++;
      return { ok: true, text: "must not replay", provider: "gemini", model: "fixture" };
    } });
    assert.equal(calls, 0);
    assert.equal(next.runs[0]!.modelOperation!.state, "uncertain");
  });

  it("a local tick will not resume a run with an unknown stop outcome", () => {
    const ws = started("Personal assistant", "List projects");
    const run = ws.runs[0]!;
    ws.runs[0] = { ...run, stopDispatchOutcome: "outcome_unknown" };
    const next = tickFleet(ws, { now: LATER, workerId: "local" });
    assert.equal(next.runs[0]!.state, "queued");
    assert.equal(next.runs[0]!.step, 0);
    assert.equal(next.runs[0]!.stopDispatchOutcome, "outcome_unknown");
  });

  it("a local tick counts runs admitted earlier in the same pass", () => {
    const first = started("Personal assistant", "List projects");
    const agentId = first.agents[0]!.id;
    const second = enqueueRun(first, agentId, "List chats", NOW);
    assert.ok(second.ok);
    if (!second.ok) return;

    const admittedId = second.ws.runs[0]!.id;
    const queuedId = second.ws.runs[1]!.id;
    const ticked = tickFleet(second.ws, { now: NOW, workerId: "local-worker" });
    const admitted = ticked.runs.find(run => run.id === admittedId)!;
    const backpressured = ticked.runs.find(run => run.id === queuedId)!;
    assert.equal(admitted.state, "running");
    assert.equal(admitted.step, 1);
    assert.equal(backpressured.state, "queued");
    assert.equal(backpressured.step, 0);
    assert.deepEqual(agentRunCapacity(ticked, agentId, NOW), { available: false, active: 1, limit: 1 });
  });

  it("local same-pass admission respects every configured cap from one through four", () => {
    for (const limit of [1, 2, 3, 4]) {
      const made = addCustomAgent(emptyWorkspace(), {
        name: `Cap ${limit} agent`, instructions: "Read only", tools: ["list_projects"], maxConcurrentRuns: limit,
      }, NOW);
      assert.ok(made.ok);
      if (!made.ok) continue;
      let queued = made.ws;
      for (let index = 0; index < 5; index++) {
        const next = enqueueRun(queued, made.agent.id, "List projects", NOW);
        assert.ok(next.ok);
        if (next.ok) queued = next.ws;
      }

      const ticked = tickFleet(queued, { now: NOW, workerId: "cap-matrix-worker" });
      const active = ticked.runs.filter(run => run.agentId === made.agent.id && run.state === "running" && Date.parse(run.leaseUntil ?? "") > Date.parse(NOW));
      const pending = ticked.runs.filter(run => run.agentId === made.agent.id && run.state === "queued");
      assert.equal(active.length, limit, `cap ${limit}`);
      assert.equal(pending.length, 5 - limit, `queued work at cap ${limit}`);
      assert.equal(agentRunCapacity(ticked, made.agent.id, NOW).active, limit, `accounted cap ${limit}`);
    }
  });

  it("a full agent queue leaves later local runs queued until its active lease expires", () => {
    let ws = started();
    const agentId = ws.agents[0]!.id;
    const extra = enqueueRun(ws, agentId, "List projects", NOW);
    assert.ok(extra.ok);
    if (!extra.ok) return;
    const activeId = ws.runs[0]!.id;
    ws = {
      ...extra.ws,
      runs: extra.ws.runs.map(run => run.id === activeId
        ? { ...run, state: "running" as const, workerId: "other-worker", leaseUntil: "2026-04-01T12:01:00.000Z" }
        : run),
    };
    assert.equal(tick(ws, LATER), ws);
    assert.equal(ws.runs.find(run => run.id === extra.run.id)!.state, "queued");
    const afterExpiry = tick(ws, "2026-04-01T12:01:01.000Z");
    assert.ok(afterExpiry.runs.find(run => run.id === extra.run.id)!.step > 0);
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
    assert.equal(modelCallsUsedForRun(claim.ws.runs.find(run => run.id === queued.run.id)!), 1, "a durable claim reserves one per-run slot");
    assert.equal(claimFleetModelStep(claim.ws, queued.run.id, "operation-2", NOW).ok, false);
    const wrong = completeFleetModelStep(claim.ws, claim.request, { ok: true, provider: "grok", text: "wrong", dispatched: true }, NOW);
    assert.equal(wrong.runs[0].result, "");
    assert.equal(wrong.runs[0].modelOperation?.state, "uncertain");
    assert.equal(modelCallsUsedForRun(wrong.runs[0]!), 1, "an uncertain dispatch remains reserved and cannot be replayed");
    const right = completeFleetModelStep(claim.ws, claim.request, { ok: true, provider: "gemini", model: "fixture", text: "verified fixture answer", dispatched: true }, NOW);
    assert.equal(right.runs[0].result, "verified fixture answer");
    assert.equal(right.runs[0].step, 1);
    assert.equal(modelCallsUsedForRun(right.runs[0]!), 1, "the confirmed receipt consumes one call without double counting the claim");
    const notSent = completeFleetModelStep(claim.ws, claim.request, { ok: false, provider: "gemini", error: "Stopped before provider dispatch", dispatched: false }, NOW);
    assert.equal(notSent.runs[0].modelOperation, undefined);
    assert.equal(modelCallsUsedForRun(notSent.runs[0]!), 0, "a known pre-dispatch refusal releases the reserved slot");
    const missingDispatch = completeFleetModelStep(claim.ws, claim.request, {
      ok: true, provider: "gemini", model: "fixture", text: "unverified adapter answer", dispatched: false,
    }, NOW);
    assert.equal(missingDispatch.runs[0].result, "");
    assert.equal(missingDispatch.runs[0].step, 0);
    assert.equal(missingDispatch.runs[0].stepResults?.length ?? 0, 0);
    assert.equal(missingDispatch.runs[0].modelOperation?.state, "uncertain");
    assert.equal(modelCallsUsedForRun(missingDispatch.runs[0]!), 1, "missing dispatch evidence keeps the reserved slot fenced");
    assert.equal(claimFleetModelStep(missingDispatch, queued.run.id, "operation-3", NOW).ok, false);
  });

  it("enforces a zero model-call budget during planning and before either local or durable dispatch", () => {
    const made = addCustomAgent(emptyWorkspace(), {
      name: "No-model budget", instructions: "Do not call a model", tools: ["list_projects", "model"],
      chatProvider: "gemini", maxModelCalls: 0,
    }, NOW);
    assert.ok(made.ok);
    if (!made.ok) return;
    assert.equal(enqueueRun(made.ws, made.agent.id, "Analyze these notes", NOW).ok, false, "planning does not queue a model goal with a zero-call cap");
    const queued = enqueueRun(made.ws, made.agent.id, "List projects", NOW);
    assert.ok(queued.ok);
    if (!queued.ok) return;
    const tampered = {
      ...queued.ws,
      runs: queued.ws.runs.map(run => run.id === queued.run.id ? { ...run, plan: buildTaskPlan("Analyze these notes", ["model"]) } : run),
    };
    let localCalls = 0;
    const blockedLocal = tickFleet(tampered, { now: NOW, workerId: "model-budget-test", model: () => {
      localCalls++;
      return { ok: true, text: "Must not dispatch", provider: "gemini", model: "fixture" };
    } });
    assert.equal(localCalls, 0);
    assert.equal(blockedLocal.runs[0]?.state, "failed");
    assert.match(blockedLocal.runs[0]?.error ?? "", /model-call limit/);
    const blockedDurable = claimFleetModelStep(tampered, queued.run.id, "must-not-claim", NOW);
    assert.equal(blockedDurable.ok, false);
    if (!blockedDurable.ok) assert.match(blockedDurable.error, /model-call limit/);
    assert.equal(tampered.runs[0]?.modelOperation, undefined);
  });

  it("counts sequential model receipts against one pinned per-run budget", () => {
    const made = addCustomAgent(emptyWorkspace(), {
      name: "Two-call budget", instructions: "Use the approved model route", tools: ["model", "list_projects"],
      chatProvider: "gemini", maxModelCalls: 2,
    }, NOW);
    assert.ok(made.ok);
    if (!made.ok) return;
    const queued = enqueueRun(made.ws, made.agent.id, "Draft a bounded answer", NOW);
    assert.ok(queued.ok);
    if (!queued.ok) return;
    const step = queued.run.plan[0]!;
    const plan = [
      { ...step, id: "step-1", dependsOn: [] },
      { ...step, id: "step-2", dependsOn: ["step-1"] },
    ];
    const planned = { ...queued.ws, runs: queued.ws.runs.map(run => run.id === queued.run.id ? { ...run, plan } : run) };
    const firstReview = tickFleet(planned, { now: NOW, workerId: "first-model-review" });
    const firstApproval = firstReview.runs[0]!.pendingApproval!;
    const firstGrant = approveRunAction(firstReview, queued.run.id, firstApproval.id, NOW);
    const firstClaim = claimFleetModelStep(firstGrant, queued.run.id, "model-operation-1", NOW);
    assert.equal(firstClaim.ok, true);
    if (!firstClaim.ok) return;
    const firstReceipt = completeFleetModelStep(firstClaim.ws, firstClaim.request, {
      ok: true, provider: "gemini", text: "First bounded answer", dispatched: true,
    }, NOW);
    assert.equal(modelCallsUsedForRun(firstReceipt.runs[0]!), 1);

    const secondReview = tickFleet(firstReceipt, { now: LATER, workerId: "second-model-review" });
    const secondApproval = secondReview.runs[0]!.pendingApproval!;
    const secondGrant = approveRunAction(secondReview, queued.run.id, secondApproval.id, LATER);
    const secondClaim = claimFleetModelStep(secondGrant, queued.run.id, "model-operation-2", LATER);
    assert.equal(secondClaim.ok, true, "a completed operation can be replaced by the next separately approved model step");
    if (!secondClaim.ok) return;
    assert.equal(modelCallsUsedForRun(secondClaim.ws.runs[0]!), 2, "the second durable claim reserves the final slot");
    const secondReceipt = completeFleetModelStep(secondClaim.ws, secondClaim.request, {
      ok: true, provider: "gemini", text: "Second bounded answer", dispatched: true,
    }, LATER);
    assert.equal(modelCallsUsedForRun(secondReceipt.runs[0]!), 2);
    assert.equal(secondReceipt.runs[0]?.step, 2);
    const persistentReceipt = {
      ...secondReceipt.runs[0]!,
      persistent: { enabled: true as const, startedAt: NOW, deadlineAt: LATER, checkInMinutes: 15 as const,
        nextCheckInAt: LATER, maxModelCalls: 2, modelCallsUsed: 2, freeOnly: true as const, lastCheckpointAt: LATER },
    };
    assert.equal(modelCallsUsedForRun(persistentReceipt), 2, "persistent checkpoint and confirmed receipts are not double-counted");
  });

  it("counts a durable model external-operation claim as one reserved call until a receipt replaces it", () => {
    const made = addCustomAgent(emptyWorkspace(), {
      name: "External model budget", instructions: "Use the selected route", tools: ["model"], chatProvider: "gemini", maxModelCalls: 2,
    }, NOW);
    assert.ok(made.ok);
    if (!made.ok) return;
    const queued = enqueueRun(made.ws, made.agent.id, "Draft one bounded answer", NOW);
    assert.ok(queued.ok);
    if (!queued.ok) return;
    const run = queued.run;
    const pendingExternal = {
      ...run,
      externalOperation: { id: "external-model-operation", stepId: run.plan[run.step]!.id, state: "dispatching" as const, startedAt: NOW },
    };
    assert.equal(modelCallsUsedForRun(pendingExternal), 1, "the durable claim reserves a model slot before response processing");
    assert.equal(modelCallsUsedForRun({ ...pendingExternal, externalOperation: { ...pendingExternal.externalOperation!, state: "unknown" } }), 1,
      "an unresolved sent-or-unknown model outcome keeps that slot reserved");
    const withReceipt = {
      ...pendingExternal,
      step: 1,
      stepResults: [{ id: `${run.id}:${run.plan[0]!.id}`, stepId: run.plan[0]!.id, tool: "model" as const, at: NOW,
        status: "success" as const, text: "A provider answer", output: "A provider answer", originalLength: 17, truncated: false, sources: [] }],
      externalOperation: { ...pendingExternal.externalOperation!, state: "succeeded" as const },
    };
    assert.equal(modelCallsUsedForRun(withReceipt), 1, "a confirmed receipt replaces the reservation without double-counting");
    assert.equal(modelCallsUsedForRun({ ...pendingExternal, externalOperation: { ...pendingExternal.externalOperation!, state: "not_sent" } }), 0,
      "a known-unsent model operation releases its reserved slot");
  });

  it("refuses a second distinct model claim for an agent at its concurrency limit", () => {
    const made = addAgentFromTemplate(emptyWorkspace(), "Personal assistant", NOW);
    assert.ok(made.ok);
    if (!made.ok) return;
    const agent = { ...made.agent, tools: ["model"] as typeof made.agent.tools, chatProvider: "gemini" };
    const initial = { ...made.ws, agents: [agent] };
    const first = enqueueRun(initial, agent.id, "Analyze the first result", NOW);
    assert.ok(first.ok);
    if (!first.ok) return;
    const second = enqueueRun(first.ws, agent.id, "Analyze the second result", NOW);
    assert.ok(second.ok);
    if (!second.ok) return;
    const waiting = tickFleet(second.ws, { now: NOW, workerId: "model-review" });
    const firstApproval = waiting.runs.find(run => run.id === first.run.id)!.pendingApproval!;
    const secondApproval = waiting.runs.find(run => run.id === second.run.id)!.pendingApproval!;
    const reviewedFirst = approveRunAction(waiting, first.run.id, firstApproval.id, NOW);
    const reviewed = approveRunAction(reviewedFirst, second.run.id, secondApproval.id, NOW);
    const unknownStop = { ...reviewed, runs: reviewed.runs.map(run => run.id === first.run.id ? { ...run, stopDispatchOutcome: "outcome_unknown" as const } : run) };
    let localCalls = 0;
    const localRetry = tickFleet(unknownStop, { now: NOW, workerId: "unknown-stop-local", model: () => {
      localCalls++;
      return { ok: true, text: "Must not replay", provider: "gemini", model: "fixture" };
    } });
    assert.equal(localCalls, 0);
    assert.equal(localRetry.runs.find(run => run.id === first.run.id)?.step, 0);
    const blockedUnknown = claimFleetModelStep(unknownStop, first.run.id, "unknown-stop-operation", NOW);
    assert.equal(blockedUnknown.ok, false);
    if (!blockedUnknown.ok) assert.match(blockedUnknown.error, /unresolved/);
    const claim = claimFleetModelStep(reviewed, first.run.id, "operation-first", NOW);
    assert.equal(claim.ok, true);
    if (!claim.ok) return;
    const blocked = claimFleetModelStep(claim.ws, second.run.id, "operation-second", NOW);
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.match(blocked.error, /concurrent-run limit/);
    assert.equal(claim.ws.runs.find(run => run.id === second.run.id)!.state, "queued");

    const settled = completeFleetModelStep(claim.ws, claim.request, { ok: true, provider: "gemini", text: "First result", dispatched: true }, NOW);
    const afterSlotFrees = claimFleetModelStep(settled, second.run.id, "operation-second", NOW);
    assert.equal(afterSlotFrees.ok, true);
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
