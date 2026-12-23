import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createAgentAccountReadTools } from "./agent-account-read-tools.server.ts";
import { selectRelevantConnectedTools } from "./agent-connected-tools.server.ts";
import { emptyWorkspace } from "./workspace.ts";

function accountWorkspace() {
  const workspace = emptyWorkspace();
  workspace.agents.push({
    id: "agent-1",
    name: "Researcher",
    description: "Finds and summarizes public sources.",
    role: "Research analyst",
    instructions: "PRIVATE AGENT INSTRUCTIONS — do not expose.",
    knowledge: "PRIVATE AGENT KNOWLEDGE — do not expose.",
    version: 3,
    tools: ["web_search"],
    projectId: null,
    memory: "off",
    maxSteps: 5,
    maxConcurrentRuns: 1,
    maxDelegatedChildren: 2,
    maxModelCalls: 8,
    approval: "ask",
    archived: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
  });
  workspace.agents.push({
    id: "agent-archived",
    name: "Archived agent",
    description: "Not active.",
    role: "Legacy",
    instructions: "not exposed",
    version: 1,
    tools: [],
    projectId: null,
    memory: "off",
    maxSteps: 1,
    maxConcurrentRuns: 1,
    maxDelegatedChildren: 2,
    maxModelCalls: 8,
    approval: "ask",
    archived: true,
    createdAt: "2025-01-01T00:00:00.000Z",
    updatedAt: "2025-01-02T00:00:00.000Z",
  });
  workspace.schedules.push({
    id: "schedule-1",
    name: "Weekly review",
    agentId: "agent-1",
    intervalMinutes: 10080,
    nextRunAt: "2026-12-14T08:00:00.000Z",
    lastRunAt: "2026-12-07T08:00:00.000Z",
    instruction: "PRIVATE SCHEDULE INSTRUCTION — do not expose.",
    enabled: true,
    lastError: "PRIVATE WORKER ERROR — do not expose.",
    timeZone: "Africa/Lagos",
    clockHour: 8,
    clockMinute: 0,
    leaseWorker: "private-worker-id",
    leaseUntil: null,
    lastStatus: "ran",
  });
  return workspace;
}

describe("owner-scoped Agent and Schedule inventory capabilities", () => {
  it("returns only safe agent and schedule summaries from the signed-in owner's snapshot", async () => {
    let loads = 0;
    const workspace = accountWorkspace();
    const tools = createAgentAccountReadTools("owner-a", {
      load: async owner => {
        assert.equal(owner, "owner-a");
        loads++;
        return workspace;
      },
      isHalted: async () => false,
    });
    assert.deepEqual(tools.map(tool => tool.name), ["list_agents", "list_schedules"]);
    assert.ok(tools.every(tool => tool.capability?.permission === "read_only" && tool.capability.readiness === "ready"));

    const agentList = await tools[0]!.run({}, new AbortController().signal);
    assert.equal(agentList.ok, true);
    assert.match(agentList.text, /Researcher/);
    assert.match(agentList.text, /Research analyst/);
    assert.doesNotMatch(agentList.text, /Archived agent|PRIVATE AGENT INSTRUCTIONS|PRIVATE AGENT KNOWLEDGE|agent-1|web_search/);

    const scheduleList = await tools[1]!.run({}, new AbortController().signal);
    assert.equal(scheduleList.ok, true);
    assert.match(scheduleList.text, /Weekly review — enabled/);
    assert.match(scheduleList.text, /Africa\/Lagos/);
    assert.match(scheduleList.text, /status ran/);
    assert.doesNotMatch(scheduleList.text, /PRIVATE SCHEDULE INSTRUCTION|PRIVATE WORKER ERROR|private-worker-id|schedule-1|agent-1/);
    assert.equal(loads, 2);
    assert.deepEqual(selectRelevantConnectedTools(tools, "List my agents and schedules").map(tool => tool.name).sort(), ["list_agents", "list_schedules"]);
    assert.deepEqual(selectRelevantConnectedTools(tools, "When is my next schedule?").map(tool => tool.name), ["list_schedules"]);
    assert.deepEqual(selectRelevantConnectedTools(tools, "What agents do I have?").map(tool => tool.name), ["list_agents"]);
  });

  it("filters each inventory by a bounded query without exposing private fields", async () => {
    const tools = createAgentAccountReadTools("owner-a", {
      load: async () => accountWorkspace(),
      isHalted: async () => false,
    });
    const agents = await tools[0]!.run({ query: "research" }, new AbortController().signal);
    assert.match(agents.text, /Researcher/);
    const noAgent = await tools[0]!.run({ query: "missing" }, new AbortController().signal);
    assert.equal(noAgent.text, "No agents matched that filter.");
    const schedules = await tools[1]!.run({ query: "weekly" }, new AbortController().signal);
    assert.match(schedules.text, /Weekly review/);
    const noSchedule = await tools[1]!.run({ query: "monthly" }, new AbortController().signal);
    assert.equal(noSchedule.text, "No schedules matched that filter.");
  });

  it("honors explicit account tool revocation for Agents and Schedules", async () => {
    const workspace = accountWorkspace();
    workspace.toolPermissions = { list_agents: false, list_schedules: true };
    const tools = createAgentAccountReadTools("owner-a", {
      load: async () => workspace,
      isHalted: async () => false,
    });
    const denied = await tools[0]!.run({}, new AbortController().signal);
    assert.equal(denied.ok, false);
    assert.match(denied.text, /turned off/);
    const allowed = await tools[1]!.run({}, new AbortController().signal);
    assert.equal(allowed.ok, true);
    assert.match(allowed.text, /Weekly review/);
  });

  it("blocks reads during emergency stop and never loads the owner snapshot", async () => {
    let loads = 0;
    const tools = createAgentAccountReadTools("owner-a", {
      load: async () => { loads++; return accountWorkspace(); },
      isHalted: async () => true,
    });
    const result = await tools[0]!.run({}, new AbortController().signal);
    assert.equal(result.ok, false);
    assert.match(result.text, /Emergency stop/);
    assert.equal(loads, 0);
  });

  it("rejects unexpected query fields and reports storage failure instead of empty inventory", async () => {
    let loads = 0;
    const tools = createAgentAccountReadTools("owner-a", {
      load: async () => { loads++; throw new Error("storage unavailable"); },
      isHalted: async () => false,
    });
    const invalid = await tools[0]!.run({ query: "research", ownerId: "other" }, new AbortController().signal);
    assert.equal(invalid.ok, false);
    assert.equal(loads, 0);
    const failed = await tools[0]!.run({}, new AbortController().signal);
    assert.equal(failed.ok, false);
    assert.match(failed.text, /could not be verified/);
    assert.equal(loads, 1);
  });
});
