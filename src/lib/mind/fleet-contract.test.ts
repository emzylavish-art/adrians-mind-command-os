import assert from "node:assert/strict";
import { test } from "node:test";
import { addCustomAgent, addSchedule, agentRunCapacity, approveRunAction, approveRunBatch, assignDelegation, clearFinishedRuns, cancelRun, configureSchedulePolicy, enqueueRun, hasUnresolvedRunOutcome, readFleet, resumeRun, revokeRunApproval, reviewMissedSchedule, runDueSchedules, selectDelegatedAgent, tickFleet, type FleetTool, type TickEnv } from "./fleet.ts";
import { emptyWorkspace, normalizeWorkspace } from "./workspace.ts";
import { scheduleOccurrences } from "./schedule-policy.ts";

const NOW = "2026-11-25T12:00:00.000Z";
function queued(tools: FleetTool[], goal = tools.includes("browser") ? "Read https://example.test/a" : "Fixture task", extra = {}) {
  const agent = addCustomAgent(emptyWorkspace(), { name: "Fixture", instructions: "Only use approved resources.", tools, ...extra }, NOW);
  assert.ok(agent.ok);
  const run = enqueueRun(agent.ws, agent.agent.id, goal, NOW);
  assert.ok(run.ok);
  return run.ws;
}
function tick(ws: ReturnType<typeof emptyWorkspace>, env: Partial<TickEnv> = {}) { return tickFleet(ws, { now: NOW, workerId: "fixture", ...env }); }
function approve(ws: ReturnType<typeof emptyWorkspace>) { return approveRunAction(ws, ws.runs[0]!.id, ws.runs[0]!.pendingApproval!.id, NOW); }

test("AA107: the validated plan, not the available-tools array, chooses the dispatched operation", () => {
  const ws = queued(["list_projects", "list_chats", "search_notes"]);
  ws.runs[0]!.plan = [{ id: "chosen", title: "List chats", tool: "list_chats", dependsOn: [], need: "none" }];
  const result = tick(ws);
  assert.equal(result.runs[0]!.stepResults![0]!.tool, "list_chats");
  assert.doesNotMatch(result.runs[0]!.result, /list_projects/);
});

test("AA107: invalid dependencies and capabilities fail closed", () => {
  for (const plan of [
    [{ id: "bad", title: "bad", tool: "model" as const, dependsOn: [], need: "model" as const }],
    [{ id: "bad", title: "bad", tool: "list_chats" as const, dependsOn: ["missing"], need: "none" as const }],
  ]) {
    const ws = queued(["list_chats"]); ws.runs[0]!.plan = plan;
    assert.equal(tick(ws).runs[0]!.state, "failed");
  }
});

test("AA109: the execution retains its agent configuration across serialization and rejects mid-run drift", () => {
  const ws = queued(["list_projects"]);
  assert.equal(readFleet(ws).runs[0]!.configuration!.version, 1);
  ws.agents[0]!.version = 2;
  const next = tick(ws);
  assert.equal(next.runs[0]!.state, "failed");
  assert.equal(next.runs[0]!.configuration!.version, 1);
});

test("AA110: long instructions and goals are rejected without silently dropping requirements", () => {
  const made = addCustomAgent(emptyWorkspace(), { name: "Long", tools: ["list_projects"], instructions: "x".repeat(2000) + "MANDATORY" }, NOW);
  assert.equal(made.ok, false);
  const ws = queued(["list_projects"]);
  assert.equal(enqueueRun(ws, ws.agents[0]!.id, "x".repeat(2000) + "MANDATORY", NOW).ok, false);
});

test("AA111/223: exhausting a step limit cannot mark unfinished work complete", () => {
  let ws = queued(["list_projects", "list_chats"]);
  ws.runs[0]!.maxSteps = 1;
  ws = tick(tick(ws));
  assert.equal(ws.runs[0]!.state, "failed");
  assert.match(ws.runs[0]!.error, /unfinished/);
  assert.equal(ws.runs[0]!.stepResults!.length, 1);
});

test("AA111/223: completed steps and verified objectives are distinct", () => {
  let ws = queued(["list_projects"]);
  ws = tick(tick(ws));
  assert.equal(ws.runs[0]!.state, "completed");
  assert.equal(ws.runs[0]!.verification!.state, "unverified");
  const missing = tick(tick(queued(["list_projects"])), { verify: () => ({ met: false, detail: "The requested report is missing." }) });
  assert.equal(missing.runs[0]!.state, "failed");
  assert.equal(missing.runs[0]!.verification!.state, "not_met");
});

test("AA208/209/211: approval identifies one exact destination and rejects tool labels and changed operations", () => {
  let ws = tick(queued(["browser"]));
  const request = ws.runs[0]!.pendingApproval!;
  assert.equal(request.destination, "https://example.test/a");
  assert.equal(approveRunAction(ws, ws.runs[0]!.id, "browser", NOW).runs[0]!.state, "waiting_approval");
  ws = approve(ws);
  ws.runs[0]!.goal = "Read https://example.test/b";
  let calls = 0;
  ws = tick(ws, { browser: () => { calls++; return { ok: true, title: "B", excerpt: "B" }; } });
  assert.equal(calls, 0);
  assert.equal(ws.runs[0]!.state, "waiting_approval");
  assert.equal(ws.runs[0]!.pendingApproval!.destination, "https://example.test/b");
  assert.notEqual(ws.runs[0]!.pendingApproval!.id, request.id);
});

test("AA209: completed and canceled runs cannot acquire new authorization", () => {
  let ws = tick(queued(["browser"]));
  const request = ws.runs[0]!.pendingApproval!;
  ws = cancelRun(ws, ws.runs[0]!.id, NOW);
  assert.equal(approveRunAction(ws, ws.runs[0]!.id, request.id, NOW).runs[0]!.pendingApproval!.state, "revoked");
  ws.runs[0]!.state = "completed";
  assert.equal(approveRunAction(ws, ws.runs[0]!.id, request.id, NOW).runs[0]!.state, "completed");
});

test("AA210: grants expire and are consumed once on dispatch", () => {
  let ws = approve(tick(queued(["browser"])));
  const expired = tick(ws, { now: "2026-11-25T12:06:00.000Z", browser: () => { throw Error("must not dispatch"); } });
  assert.equal(expired.runs[0]!.state, "waiting_approval");
  let calls = 0;
  ws = tick(ws, { browser: () => { calls++; return { ok: true, title: "A", excerpt: "Confirmed page" }; } });
  ws = tick(ws, { browser: () => { calls++; return { ok: true, title: "A", excerpt: "Duplicated" }; } });
  assert.equal(calls, 1);
  assert.equal(ws.runs[0]!.pendingApproval, undefined);
  assert.equal(ws.runs[0]!.approvalHistory!.at(-1)!.state, "consumed");
});

test("AA211: multiple possible browser destinations fail before requesting approval", () => {
  const ws = tick(queued(["browser"], "Read https://example.test/a and https://example.test/b"));
  assert.equal(ws.runs[0]!.state, "failed");
  assert.equal(ws.runs[0]!.pendingApproval, undefined);
});

test("AA212: ask-mode local reads require the specific current grant", () => {
  let ws = queued(["search_notes"]);
  ws.agents[0]!.approval = "ask"; ws.runs[0]!.configuration!.approval = "ask";
  ws = tick(ws);
  assert.equal(ws.runs[0]!.state, "waiting_approval");
  assert.equal(ws.runs[0]!.step, 0);
  ws = tick(approve(ws));
  assert.equal(ws.runs[0]!.step, 1);
});

test("AA213: delegated children retain permission ceilings and inherit no grants", () => {
  let ws = queued(["list_projects", "delegate"], "Alpha and Beta");
  ws = tick(tick(ws));
  const parent = ws.runs.find(run => !run.parentId)!;
  const children = ws.runs.filter(run => run.parentId);
  assert.equal(children.length, 2);
  for (const child of children) {
    assert.deepEqual(child.approvedActions, []);
    assert.equal(child.pendingApproval, undefined);
    assert.equal(child.configuration!.projectId, parent.configuration!.projectId);
    assert.ok(child.plan.every(step => step.tool !== "delegate" && parent.configuration!.tools.includes(step.tool)));
  }
});

test("AA215: revocation prevents a queued dispatch and resume requests a fresh grant", () => {
  let ws = approve(tick(queued(["browser"])));
  ws = revokeRunApproval(ws, ws.runs[0]!.id, NOW);
  assert.equal(ws.runs[0]!.state, "paused");
  ws = resumeRun(ws, ws.runs[0]!.id);
  ws = tick(ws, { browser: () => { throw Error("revoked dispatch"); } });
  assert.equal(ws.runs[0]!.state, "waiting_approval");
});

test("AA218/219: a successful empty search is a structured successful result", () => {
  let ws = tick(queued(["web_search"], "missing query"), { search: () => ({ ok: true, citations: [], error: "" }) });
  assert.equal(ws.runs[0]!.stepResults![0]!.status, "empty");
  ws = tick(ws);
  assert.equal(ws.runs[0]!.state, "completed");
});

test("AA219/217: the model receives structured sources and records the selected provider", () => {
  let ws = tick(queued(["web_search", "model"], "Research and analyze fixture", { chatProvider: "gemini" }), { search: () => ({ ok: true, citations: [{ id: "S1", title: "Source", url: "https://example.test", excerpt: "UNIQUE_PASSAGE" }], error: "" }) });
  ws = tick(ws);
  ws = approve(ws);
  ws = tick(ws, { model: request => {
    assert.equal(request.provider, "gemini");
    assert.equal(request.results[0]!.sources[0]!.excerpt, "UNIQUE_PASSAGE");
    return { ok: true, text: "Fixture answer", provider: "gemini", model: "fixture-model" };
  } });
  assert.equal(ws.runs[0]!.step, 2);
  assert.match(ws.runs[0]!.result, /Fixture answer/);
});

test("AA216: an invalid Gmail success receipt stays unresolved, survives reload, and occupies one capacity slot", () => {
  let ws = queued(["gmail_send"], "Send the reviewed fixture", { maxConcurrentRuns: 1 });
  ws.runs[0]!.plan[0]!.input = { accountId: "owner@example.test", recipients: ["recipient@example.test"], subject: "Fixture", body: "Synthetic message" };
  ws = approve(tick(ws));
  const bad = tick(ws, { gmail: () => ({ ok: true, accountId: "other@example.test", operationId: "id1", text: "Sent" }) });
  const failed = bad.runs[0]!;
  assert.equal(failed.state, "failed");
  assert.equal(failed.externalOperation?.state, "unknown");
  assert.equal(hasUnresolvedRunOutcome(failed), true);
  const missingReceipt = tick(ws, { gmail: () => ({ ok: true, accountId: "owner@example.test", operationId: "", text: "Sent" }) });
  assert.equal(missingReceipt.runs[0]!.externalOperation?.state, "unknown");
  const emptyReceipt = tick(ws, { gmail: () => ({ ok: true, accountId: "owner@example.test", operationId: "id1", text: "" }) });
  assert.equal(emptyReceipt.runs[0]!.externalOperation?.state, "unknown");
  const good = tick(ws, { gmail: () => ({ ok: true, accountId: "owner@example.test", operationId: "id1", text: "Accepted by provider" }) });
  assert.equal(good.runs[0]!.step, 1);
  assert.equal(good.runs[0]!.externalOperation, undefined);

  const restored = normalizeWorkspace(JSON.parse(JSON.stringify(bad)));
  assert.equal(restored.runs[0]!.externalOperation?.state, "unknown");
  assert.equal(agentRunCapacity(restored, restored.agents[0]!.id, NOW).active, 1);
  const second = enqueueRun(restored, restored.agents[0]!.id, "Send another reviewed fixture", NOW);
  assert.ok(second.ok);
  if (!second.ok) return;
  let calls = 0;
  const blocked = tick(second.ws, { gmail: () => { calls++; return { ok: true, accountId: "owner@example.test", operationId: "id2", text: "Must not send" }; } });
  assert.equal(calls, 0);
  assert.equal(blocked.runs.find(run => run.id === second.run.id)!.state, "queued");
  assert.deepEqual(agentRunCapacity(blocked, restored.agents[0]!.id, NOW), { available: false, active: 1, limit: 1 });
});

test("local adapter failures default to unknown; explicit not_sent and rejected dispositions remain known", () => {
  const ready = () => approve(tick(queued(["model"], "Analyze fixture", { chatProvider: "gemini" })));
  const thrown = tick(ready(), { model: () => { throw Error("response lost"); } });
  assert.equal(thrown.runs[0]!.externalOperation?.state, "unknown");
  assert.match(thrown.runs[0]!.error, /outcome (?:is|may be) unknown/i);
  const malformed = tick(ready(), { model: () => ({ ok: true, text: "Answer", provider: "openai", model: "fixture-model" }) });
  assert.equal(malformed.runs[0]!.externalOperation?.state, "unknown");
  const unspecified = tick(ready(), { model: () => ({ ok: false, error: "Adapter declined without stating whether it dispatched." }) });
  assert.equal(unspecified.runs[0]!.externalOperation?.state, "unknown");

  for (const outcome of ["not_sent", "rejected"] as const) {
    const known = tick(ready(), { model: () => ({ ok: false, error: "Known refusal", outcome }) });
    assert.equal(known.runs[0]!.externalOperation, undefined);
    assert.equal(hasUnresolvedRunOutcome(known.runs[0]!), false);
  }
});

test("AA220/221: the full bounded browser extraction reaches the next step and marks its short preview", () => {
  let ws = approve(tick(queued(["browser", "model"], "Read https://example.test/a", { chatProvider: "gemini" })));
  const passage = "x".repeat(9900) + "ESSENTIAL_END";
  ws = tick(ws, { browser: () => ({ ok: true, title: "Example", excerpt: passage }) });
  assert.equal(ws.browserSessions[0]!.excerpt.length, 500);
  assert.equal(ws.browserSessions[0]!.excerptTruncated, true);
  assert.match(ws.runs[0]!.stepResults![0]!.text, /ESSENTIAL_END/);
  const restored = readFleet(ws);
  assert.match(restored.runs[0]!.stepResults![0]!.text, /ESSENTIAL_END/);
});

test("AA222: a thrown adapter fails only its run and keeps unrelated execution working", () => {
  const ws = queued(["web_search"], "Query");
  const local = addCustomAgent(ws, { name: "Local", tools: ["list_projects"], instructions: "Read" }, NOW); assert.ok(local.ok);
  const second = enqueueRun(local.ws, local.agent.id, "List", NOW); assert.ok(second.ok);
  const result = tick(second.ws, { search: () => { throw Error("private credential details must not leak"); } });
  assert.equal(result.runs.find(run => run.id === ws.runs[0]!.id)!.state, "failed");
  assert.equal(result.runs.find(run => run.id === second.run.id)!.step, 1);
  assert.doesNotMatch(JSON.stringify(result), /private credential/);
});

test("AA061/062: fixed-rate scheduling preserves its anchor and fixed-delay is explicit", () => {
  const job = { nextRunAt: NOW, intervalMinutes: 60, timeZone: "UTC", clockHour: null, clockMinute: null };
  const delayed = "2026-11-25T15:12:00.000Z";
  assert.equal(scheduleOccurrences(job, delayed).nextRunAt, "2026-11-25T16:00:00.000Z");
  assert.equal(scheduleOccurrences({ ...job, timing: "fixed_delay" }, delayed).nextRunAt, "2026-11-25T16:12:00.000Z");
  assert.equal(scheduleOccurrences({ ...job, missedPolicy: "skip" }, delayed).occurrences.length, 0);
  assert.equal(scheduleOccurrences({ ...job, missedPolicy: "ask" }, delayed).needsReview, true);
  assert.equal(scheduleOccurrences({ ...job, missedPolicy: "all" }, delayed).occurrences.length, 4);
  assert.equal(scheduleOccurrences(job, delayed).occurrences.length, 1);
});

test("AA061: recovery records stable occurrence IDs and never queues a duplicate", () => {
  const ws = queued(["list_projects"]);
  const saved = addSchedule(ws, "Hourly", ws.agents[0]!.id, 60, NOW); assert.ok(saved.ok);
  const configured = configureSchedulePolicy(saved.ws, saved.ws.schedules[0]!.id, { missedPolicy: "all" });
  const now = "2026-11-25T15:12:00.000Z";
  const job = configured.schedules[0]!;
  const expected = Array.from({ length: 4 }, (_, index) => "scheduled:" + job.id + ":" + new Date(Date.parse(job.nextRunAt) + index * 3_600_000).toISOString());
  let next = runDueSchedules(configured, now);
  for (let index = 0; index < expected.length; index++) {
    assert.equal(next.runs.filter(run => run.id.startsWith("scheduled:")).length, index + 1);
    assert.ok(next.runs.some(run => run.id === expected[index]));
    const repeated = runDueSchedules(normalizeWorkspace(JSON.parse(JSON.stringify(next))), now);
    assert.equal(repeated.runs.length, next.runs.length);
    next = runDueSchedules({ ...repeated, runs: repeated.runs.map(run => run.id.startsWith("scheduled:") ? { ...run, state: "completed" as const } : run) }, now);
  }
  assert.deepEqual(next.runs.filter(run => run.id.startsWith("scheduled:")).map(run => run.id).sort(), expected.sort());
  assert.equal(next.schedules[0]!.nextRunAt, "2026-11-25T16:00:00.000Z");
  assert.equal(next.schedules[0]!.occurrences?.length, 4);
  assert.equal(runDueSchedules(normalizeWorkspace(JSON.parse(JSON.stringify(next))), now).runs.length, next.runs.length);
});

test("AA061: approving missed work does not loop back to the same review", () => {
  const ws = queued(["list_projects"]);
  const saved = addSchedule(ws, "Hourly", ws.agents[0]!.id, 60, NOW); assert.ok(saved.ok);
  const job = saved.ws.schedules[0]!;
  let next = configureSchedulePolicy(saved.ws, job.id, { missedPolicy: "ask" });
  next = runDueSchedules(next, "2026-11-25T15:12:00.000Z");
  assert.equal(next.schedules[0]!.recoveryPending, true);
  next = reviewMissedSchedule(next, job.id, true, "2026-11-25T15:12:00.000Z");
  next = runDueSchedules(next, "2026-11-25T15:12:10.000Z");
  assert.equal(next.schedules[0]!.recoveryPending, false);
  assert.equal(next.runs.filter(run => run.id.startsWith("scheduled:")).length, 1);
  assert.equal(next.schedules[0]!.missedPolicy, "ask");
});

test("AA108/213: delegation chooses a matching specialist only within the parent's capability and project ceiling", () => {
  const ws = queued(["web_search", "model", "delegate"], "Research sources and Analyze findings", { chatProvider: "gemini" });
  const parent = ws.agents[0]!;
  const research = addCustomAgent(ws, { name: "Research specialist", instructions: "Read sources", tools: ["web_search"], chatProvider: "gemini" }, NOW); assert.ok(research.ok);
  const analyst = addCustomAgent(research.ws, { name: "Analyze specialist", instructions: "Analyze", tools: ["model"], chatProvider: "gemini" }, NOW); assert.ok(analyst.ok);
  assert.equal(selectDelegatedAgent(analyst.ws.agents, parent, "Research sources").id, research.agent.id);
  assert.equal(selectDelegatedAgent(analyst.ws.agents, parent, "Analyze findings").id, analyst.agent.id);
  const escalated = { ...research.agent, tools: ["web_search", "gmail_send"] as FleetTool[] };
  assert.equal(selectDelegatedAgent([escalated], parent, "Research sources").id, parent.id);
  assert.equal(selectDelegatedAgent([{ ...research.agent, projectId: "other-project" }], parent, "Research sources").id, parent.id);
});

test("AA240: the per-agent child-run cap governs assignment, dispatch, and pinned configuration", () => {
  const ws = queued(["list_projects", "delegate"], "Alpha and Beta", { maxDelegatedChildren: 1 });
  const parent = ws.runs[0]!;
  assert.equal(parent.configuration?.maxDelegatedChildren, 1);
  assert.equal(parent.definition?.maxDelegatedChildren, 1);
  assert.equal(assignDelegation(ws, parent.id, 1, parent.agentId).runs[0]?.delegations, undefined, "assignment controls cannot target a child slot above the cap");

  const overassigned = {
    ...ws,
    runs: ws.runs.map(run => run.id === parent.id ? {
      ...run,
      delegations: [
        { agentId: parent.agentId, goal: "Alpha", allowedTools: ["list_projects"] as FleetTool[], maxSteps: 2 },
        { agentId: parent.agentId, goal: "Beta", allowedTools: ["list_projects"] as FleetTool[], maxSteps: 2 },
      ],
    } : run),
  };
  const refusedWorkspace = tick(tick(overassigned));
  const refused = refusedWorkspace.runs.find(run => run.id === parent.id)!;
  assert.equal(refused.state, "failed");
  assert.match(refused.error, /assignments do not match/i);
  assert.equal(refusedWorkspace.runs.filter(run => run.parentId === parent.id).length, 0, "an over-cap assignment creates no children");

  const drifted = { ...ws, agents: ws.agents.map(agent => agent.id === parent.agentId ? { ...agent, maxDelegatedChildren: 2 } : agent) };
  const driftedResult = tick(drifted);
  assert.equal(driftedResult.runs.find(run => run.id === parent.id)?.state, "failed");
  assert.match(driftedResult.runs.find(run => run.id === parent.id)?.error ?? "", /configuration changed/i);
  assert.equal(driftedResult.runs.some(run => run.parentId === parent.id), false, "a queued run does not silently adopt a different fan-out cap");
});

test("AA225: persisted step evidence must bind to one exact run, plan step, and planned tool", () => {
  const ws = queued(["list_projects", "list_chats"], "Fixture task");
  const run = ws.runs[0]!;
  const resultFor = (id: string, stepId: string, tool: FleetTool, text = "Bounded fixture evidence") => ({
    id, stepId, tool, at: NOW, status: "success" as const, text,
    originalLength: text.length, truncated: false, sources: [],
  });
  const load = (stepResults: unknown[]) => readFleet({ ...ws, runs: [{ ...run, stepResults }] }).runs[0]!;
  const valid = resultFor(`${run.id}:step-1`, "step-1", "list_projects");

  assert.equal(load([valid]).stepResults?.length, 1);
  assert.equal(load([resultFor("step-1", "step-1", "list_projects")]).stepResults?.length, 0, "step-only IDs do not identify the owning run");
  assert.equal(load([resultFor(`${run.id}:step-1`, "step-1", "list_chats")]).stepResults?.length, 0, "the tool must match the planned operation");
  assert.equal(load([resultFor("foreign-run:step-1", "step-1", "list_projects")]).stepResults?.length, 0, "a receipt from another run cannot be reused");
  assert.equal(load([resultFor(`${run.id}:unknown`, "unknown", "list_projects")]).stepResults?.length, 0, "unknown plan steps are not evidence");
  assert.equal(load([valid, resultFor(`${run.id}:step-1`, "step-1", "list_projects", "Conflicting duplicate")]).stepResults?.length, 0, "duplicate results for one step are ambiguous and dropped together");
  assert.equal(load([valid, { ...valid, status: "claimed" }]).stepResults?.length, 0, "a malformed duplicate cannot leave its valid twin usable");
  assert.equal(load([valid, { ...valid, stepId: undefined }]).stepResults?.length, 0, "a malformed duplicate identity cannot leave its valid twin usable");
  assert.equal(load([{ ...valid, status: undefined }]).stepResults?.length, 0, "missing status is not normalized into success");
  assert.equal(load([{ ...valid, id: undefined }]).stepResults?.length, 0, "a receipt without a run-linked identity is malformed");
});

test("AA225: a wrong-tool receipt cannot satisfy a dependent step", () => {
  const ws = queued(["list_projects", "list_chats"], "Fixture task");
  const run = ws.runs[0]!;
  ws.runs[0] = {
    ...run,
    state: "queued",
    step: 1,
    stepResults: [{
      id: `${run.id}:step-1`, stepId: "step-1", tool: "list_chats", at: NOW, status: "success",
      text: "Forged dependency evidence", originalLength: 26, truncated: false, sources: [],
    }],
  };

  const next = tick(ws);
  assert.equal(next.runs[0]!.state, "failed");
  assert.match(next.runs[0]!.error, /required step result is missing/i);
  assert.equal(next.runs[0]!.stepResults?.length, 0);
});

test("AA225: a completed state with only partial evidence cannot finish the plan", () => {
  const ws = queued(["list_projects", "list_chats"], "Fixture task");
  const run = ws.runs[0]!;
  ws.runs[0] = {
    ...run,
    state: "queued",
    step: run.plan.length,
    stepResults: [{
      id: `${run.id}:step-1`, stepId: "step-1", tool: "list_projects", at: NOW, status: "success",
      text: "Only one step has evidence", originalLength: 25, truncated: false, sources: [],
    }],
  };

  const next = tick(ws);
  assert.equal(next.runs[0]!.state, "failed");
  assert.match(next.runs[0]!.error, /complete plan-bound tool evidence/i);
});

test("AA225: a parent rejects completed delegated runs without complete plan-bound evidence", () => {
  let ws = queued(["list_projects", "delegate"], "Alpha and Beta");
  ws = tick(tick(ws));
  const parent = ws.runs.find(run => !run.parentId)!;
  const children = ws.runs.filter(run => run.parentId === parent.id);
  assert.equal(children.length, 2);
  assert.equal(parent.delegations?.length, 2, "effective specialist assignments are persisted on the parent");
  assert.equal(children.every(child => child.delegations === undefined), true, "child runs do not inherit the parent's assignment list");

  ws = {
    ...ws,
    runs: ws.runs.map(run => run.parentId === parent.id
      ? { ...run, state: "completed" as const, step: run.plan.length, result: "UNSUPPORTED_CHILD_CLAIM", stepResults: [] }
      : run),
  };
  const next = tick(ws);
  const rejected = next.runs.find(run => run.id === parent.id)!;
  assert.equal(rejected.state, "failed");
  assert.equal(rejected.step, parent.step, "the delegated plan step is not advanced");
  assert.match(rejected.error, /complete plan-bound evidence/i);
  assert.equal(rejected.stepResults?.some(result => result.tool === "delegate"), false);
  assert.doesNotMatch(rejected.result, /UNSUPPORTED_CHILD_CLAIM/);
});

test("AA225: a delegated parent rejects a completed child outside the persisted assignment", () => {
  let ws = queued(["list_projects", "delegate"], "Alpha and Beta");
  ws = tick(tick(ws));
  const parent = ws.runs.find((run) => !run.parentId)!;
  let changedOne = false;
  ws = {
    ...ws,
    runs: ws.runs.map((run) => {
      if (run.parentId !== parent.id) return run;
      const changed = !changedOne;
      changedOne = changedOne || changed;
      return {
        ...run,
        ...(changed ? { agentId: "unassigned-specialist" } : {}),
        state: "completed" as const,
        step: run.plan.length,
      };
    }),
  };

  const rejected = tick(ws).runs.find((run) => run.id === parent.id)!;
  assert.equal(rejected.state, "failed");
  assert.match(rejected.error, /expected child assignments/i);
  assert.equal(rejected.step, parent.step);
});

test("AA225: delegated children must retain their goal, scope, plan, and completion position", () => {
  for (const corruption of ["goal", "scope", "plan", "position"] as const) {
    let ws = queued(["list_projects", "delegate"], "Alpha and Beta");
    ws = tick(tick(ws));
    const parent = ws.runs.find((run) => !run.parentId)!;
    let changedOne = false;
    ws = {
      ...ws,
      runs: ws.runs.map((run) => {
        if (run.parentId !== parent.id) return run;
        const text = `Validated ${run.goal} step receipt`;
        let child = {
          ...run,
          state: "completed" as const,
          step: run.plan.length,
          result: "UNTRUSTED_CHILD_SUMMARY",
          stepResults: run.plan.map((step) => ({
            id: `${run.id}:${step.id}`, stepId: step.id, tool: step.tool, at: NOW, status: "success" as const,
            text, originalLength: text.length, truncated: false, sources: [],
          })),
        };
        if (!changedOne) {
          changedOne = true;
          if (corruption === "goal") child = { ...child, goal: "Different objective" };
          if (corruption === "scope") child = {
            ...child,
            delegationScope: {
              ...(child.delegationScope ?? { tools: [], projectId: null, memory: "off" as const }),
              tools: [...(child.delegationScope?.tools ?? []), "gmail_send"],
            },
          };
          if (corruption === "plan") child = { ...child, plan: child.plan.map((step) => ({ ...step, title: "Changed plan" })) };
          if (corruption === "position") child = { ...child, step: Math.max(0, child.plan.length - 1) };
        }
        return child;
      }),
    };

    const rejected = tick(ws).runs.find((run) => run.id === parent.id)!;
    assert.equal(rejected.state, "failed", `${corruption} drift must fail closed`);
    assert.match(rejected.error, /expected child assignments or complete plan-bound evidence/i);
    assert.equal(rejected.step, parent.step);
  }
});

test("AA225: a delegated parent derives output from complete step receipts, not child summaries", () => {
  let ws = queued(["list_projects", "delegate"], "Alpha and Beta");
  ws = tick(tick(ws));
  const parent = ws.runs.find((run) => !run.parentId)!;
  const children = ws.runs.filter((run) => run.parentId === parent.id);
  assert.equal(children.length, 2);

  ws = {
    ...ws,
    runs: ws.runs.map((run) => run.parentId === parent.id
      ? {
        ...run,
        state: "completed" as const,
        step: run.plan.length,
        result: "UNTRUSTED_CHILD_SUMMARY",
        stepResults: run.plan.map((step) => {
          const text = `Validated ${run.goal} step receipt`;
          return {
            id: `${run.id}:${step.id}`, stepId: step.id, tool: step.tool, at: NOW, status: "success" as const,
            text, originalLength: text.length, truncated: false, sources: [],
          };
        }),
      }
      : run),
  };

  const advanced = tick(ws);
  const completed = tick(advanced);
  const result = completed.runs.find((run) => run.id === parent.id)!;
  const delegated = result.stepResults?.find((step) => step.tool === "delegate");
  assert.equal(result.state, "completed");
  assert.match(delegated?.text ?? "", /Validated Alpha step receipt/);
  assert.match(delegated?.text ?? "", /Validated Beta step receipt/);
  assert.doesNotMatch(result.result, /UNTRUSTED_CHILD_SUMMARY/);
  assert.equal(result.verification?.state, "unverified");
});

test("AA214: a batch authorizes only fifty exact requests and cannot expand to a different project", () => {
  let ws = queued(["browser"]);
  for (let index = 1; index < 51; index++) {
    const made = enqueueRun(ws, ws.agents[0]!.id, `Read https://example.test/${index}`, NOW); assert.ok(made.ok); ws = made.ws;
  }
  for (let index = 0; index < 13; index++) ws = tick(ws);
  const requests = ws.runs.slice(0, 50).map(run => ({ runId: run.id, approvalId: run.pendingApproval!.id }));
  const approved = approveRunBatch(ws, requests, null, 50, NOW); assert.ok(approved.ok);
  assert.equal(approved.ws.runs.filter(run => run.pendingApproval?.state === "granted").length, 50);
  assert.equal(approved.ws.runs[50]!.pendingApproval!.state, "requested");
  assert.equal(approveRunBatch(ws, [...requests, { runId: ws.runs[50]!.id, approvalId: ws.runs[50]!.pendingApproval!.id }], null, 50, NOW).ok, false);
  assert.equal(approveRunBatch(ws, requests, "other-project", 50, NOW).ok, false);
});

test("AA112: clearing selected finished history preserves active work and unresolved external evidence", () => {
  let ws = tick(tick(queued(["list_projects"])));
  const finished = ws.runs[0]!;
  const next = enqueueRun(ws, ws.agents[0]!.id, "Continue", NOW); assert.ok(next.ok); ws = next.ws;
  ws.runs.push({ ...finished, id: "unknown", state: "failed", externalOperation: { id: "operation", stepId: "step-1", state: "unknown", startedAt: NOW } });
  ws.runs.push({ ...finished, id: "model-unknown", state: "canceled", modelOperation: { id: "model-op", state: "uncertain", provider: "gemini" } });
  ws.runs.push({ ...finished, id: "stop-unknown", state: "canceled", stopDispatchOutcome: "outcome_unknown" });
  const cleared = clearFinishedRuns(ws, ws.runs.map(run => run.id));
  assert.equal(cleared.runs.some(run => run.id === finished.id), false);
  assert.equal(cleared.runs.some(run => run.id === next.run.id), true);
  assert.equal(cleared.runs.some(run => run.id === "unknown"), true);
  assert.equal(cleared.runs.some(run => run.id === "model-unknown"), true);
  assert.equal(cleared.runs.some(run => run.id === "stop-unknown"), true);
});

test("an unresolved model dispatch cannot be resumed or deleted after a local stop", () => {
  const ws = queued(["model"]);
  const run = ws.runs[0]!;
  ws.runs[0] = { ...run, state: "waiting_external", modelOperation: { id: "pending-model", state: "uncertain", provider: "gemini" } };
  assert.equal(resumeRun(ws, run.id).runs[0]!.state, "waiting_external");
  const stopped = cancelRun(ws, run.id, NOW);
  assert.equal(stopped.runs[0]!.stopDispatchOutcome, "outcome_unknown");
  assert.equal(clearFinishedRuns(stopped, [run.id]).runs[0]?.id, run.id);
});

test("calendar jobs use absolute due instants at the fleet entry point and refuse corrupt dates", () => {
  const ws = queued(["list_projects"]);
  const made = addSchedule(ws, "Daily", ws.agents[0]!.id, 1440, NOW, "Africa/Lagos", 13, 0);
  assert.ok(made.ok);
  const job = made.ws.schedules[0]!;
  const baseline = { ...made.ws, schedules: [{ ...job, nextRunAt: "2026-11-25T13:00:00+01:00" }] };
  const at = "2026-11-25T12:30:00.000Z";
  const due = runDueSchedules(baseline, at);
  assert.equal(due.runs.filter(run => run.id.startsWith("scheduled:")).length, 1);
  assert.equal(due.schedules[0]!.nextRunAt, "2026-11-26T12:00:00.000Z");
  assert.equal(runDueSchedules(due, at), due);
  const future = { ...baseline, schedules: [{ ...job, nextRunAt: "2026-11-25T10:00:00-04:00" }] };
  assert.equal(runDueSchedules(future, at), future);
  const invalid = { ...baseline, schedules: [{ ...job, nextRunAt: "invalid" }] };
  const refused = runDueSchedules(invalid, at);
  assert.equal(refused.schedules[0]!.enabled, false);
  assert.match(refused.schedules[0]!.lastError, /invalid due time/);
  assert.equal(refused.runs.filter(run => run.id.startsWith("scheduled:")).length, 0);
  assert.equal(runDueSchedules(baseline, "invalid"), baseline);
});
