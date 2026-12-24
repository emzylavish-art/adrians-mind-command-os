import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AgentDefinitionSchema,
  AgentRunEvidenceSchema,
  ExternalOperationEvidenceSchema,
  MAX_AGENT_CONCURRENT_RUNS,
  MAX_AGENT_DELEGATED_CHILDREN,
  MAX_AGENT_MODEL_CALLS,
  AgentTaskRecordSchema,
  AgentTaskRequestSchema,
  FleetStepResultSchema,
  FleetToolCallSchema,
  RunApprovalSchema,
  RunCompletionSchema,
} from "./fleet-contracts.ts";
import { AGENT_TEMPLATES, addAgentFromTemplate, addCustomAgent, editBot, enqueueRun, hasUnresolvedRunOutcome, readFleet } from "./fleet.ts";
import { emptyWorkspace } from "./workspace.ts";

const NOW = "2026-12-16T12:00:00.000Z";
const APPROVAL = {
  id: "approval-1",
  tool: "browser",
  stepId: "step-1",
  binding: "{\"run\":\"run-1\"}",
  destination: "https://example.test/",
  requestedAt: NOW,
  expiresAt: "2026-12-16T12:05:00.000Z",
  state: "requested",
  updatedAt: NOW,
};
const RESULT = {
  output: "A bounded observation.",
  recordIds: ["project-1"],
  id: "run-1:step-1",
  stepId: "step-1",
  tool: "list_projects",
  at: NOW,
  status: "success",
  text: "A bounded observation.",
  originalLength: 23,
  truncated: false,
  sources: [{ id: "project-1", title: "Project", url: "local://project/project-1" }],
};

describe("fleet execution contracts", () => {
  it("bounds task requests and requires an explicit one-level parent binding", () => {
    assert.equal(AgentTaskRequestSchema.safeParse({ agentId: "agent-1", goal: "  Review the project  ", parentId: null, depth: 0 }).success, true);
    assert.equal(AgentTaskRequestSchema.safeParse({ agentId: "agent-1", goal: "child", parentId: "run-parent", depth: 1 }).success, true);
    assert.equal(AgentTaskRequestSchema.safeParse({ agentId: "agent-1", goal: "child", parentId: null, depth: 1 }).success, false);
    assert.equal(AgentTaskRequestSchema.safeParse({ agentId: "agent-1", goal: "root", parentId: "run-parent", depth: 0 }).success, false);
    assert.equal(AgentTaskRequestSchema.safeParse({ agentId: "agent-1", goal: "x".repeat(2_001), parentId: null, depth: 0 }).success, false);
  });

  it("accepts only registered agent definitions and tool calls within bounded schemas", () => {
    const made = addAgentFromTemplate(emptyWorkspace(), "Personal assistant", NOW);
    assert.equal(made.ok, true);
    if (!made.ok) return;
    assert.equal(AgentDefinitionSchema.safeParse(made.agent).success, true);
    assert.equal(made.agent.maxConcurrentRuns, 1);
    assert.equal(AGENT_TEMPLATES.every(template => template.maxConcurrentRuns === 1), true);
    assert.equal(made.agent.maxDelegatedChildren, MAX_AGENT_DELEGATED_CHILDREN);
    assert.equal(AGENT_TEMPLATES.every(template => template.maxDelegatedChildren === MAX_AGENT_DELEGATED_CHILDREN), true);
    assert.equal(made.agent.maxModelCalls, MAX_AGENT_MODEL_CALLS);
    assert.equal(AGENT_TEMPLATES.every(template => template.maxModelCalls === MAX_AGENT_MODEL_CALLS), true);
    assert.equal(AgentDefinitionSchema.safeParse({ ...made.agent, tools: ["shell_exec"] }).success, false);

    const call = { id: "step-1", title: "Open one reviewed page", tool: "browser", dependsOn: [], need: "browser", input: { url: "https://example.test/" }, selection: "goal" };
    assert.equal(FleetToolCallSchema.safeParse(call).success, true);
    assert.equal(FleetToolCallSchema.safeParse({ ...call, id: "step:1" }).success, false);
    assert.equal(FleetToolCallSchema.safeParse({ ...call, tool: "shell_exec" }).success, false);
    assert.equal(FleetToolCallSchema.safeParse({ ...call, input: { ...call.input, url: "x".repeat(2_001) } }).success, false);
    assert.equal(FleetToolCallSchema.safeParse({ ...call, unreviewedAuthority: true }).success, false);
  });

  it("defaults legacy agent concurrency safely and preserves a configured limit through edits", () => {
    const made = addCustomAgent(emptyWorkspace(), {
      name: "Bounded agent", instructions: "Read only", tools: ["list_projects"], maxConcurrentRuns: 3,
    }, NOW);
    assert.equal(made.ok, true);
    if (!made.ok) return;
    assert.equal(made.agent.maxConcurrentRuns, 3);
    assert.equal(AgentDefinitionSchema.safeParse({ ...made.agent, maxConcurrentRuns: 0 }).success, false);
    assert.equal(AgentDefinitionSchema.safeParse({ ...made.agent, maxConcurrentRuns: MAX_AGENT_CONCURRENT_RUNS + 1 }).success, false);
    const missingLimit = { ...made.agent };
    Reflect.deleteProperty(missingLimit, "maxConcurrentRuns");
    assert.equal(AgentDefinitionSchema.safeParse(missingLimit).success, false);
    assert.equal(addCustomAgent(emptyWorkspace(), { name: "Invalid", instructions: "", tools: ["list_projects"], maxConcurrentRuns: 0 }, NOW).ok, false);
    const defaulted = addCustomAgent(emptyWorkspace(), { name: "Default", instructions: "", tools: ["list_projects"] }, NOW);
    assert.equal(defaulted.ok, true);
    if (defaulted.ok) assert.equal(defaulted.agent.maxConcurrentRuns, 1);

    const legacy = { ...made.agent } as Partial<typeof made.agent>;
    delete legacy.maxConcurrentRuns;
    assert.equal(readFleet({ agents: [legacy] }).agents[0]?.maxConcurrentRuns, 1);
    assert.equal(readFleet({ agents: [{ ...made.agent, maxConcurrentRuns: MAX_AGENT_CONCURRENT_RUNS + 1 }] }).agents[0]?.maxConcurrentRuns, 1);
    assert.equal(readFleet({ agents: [{ ...made.agent, maxConcurrentRuns: "3" }] }).agents[0]?.maxConcurrentRuns, 1);

    const edited = editBot(made.ws, made.agent.id, { name: "Bounded agent edit", instructions: "Updated", tools: ["list_projects"] });
    assert.equal(edited.ok, true);
    if (edited.ok) {
      assert.equal(edited.agent.maxConcurrentRuns, 3);
      const changed = editBot(edited.ws, edited.agent.id, { name: "Bounded agent edit", instructions: "Updated", tools: ["list_projects"], maxConcurrentRuns: 2 });
      assert.equal(changed.ok, true);
      if (changed.ok) assert.equal(changed.agent.maxConcurrentRuns, 2);
    }
  });

  it("bounds per-agent delegation fan-out, preserves legacy defaults, and pins the limit on queued runs", () => {
    const made = addCustomAgent(emptyWorkspace(), {
      name: "Single-child manager", instructions: "Delegate within the saved cap", tools: ["list_projects", "delegate"], maxDelegatedChildren: 1,
    }, NOW);
    assert.equal(made.ok, true);
    if (!made.ok) return;
    assert.equal(made.agent.maxDelegatedChildren, 1);
    assert.equal(AgentDefinitionSchema.safeParse({ ...made.agent, maxDelegatedChildren: 0 }).success, false);
    assert.equal(AgentDefinitionSchema.safeParse({ ...made.agent, maxDelegatedChildren: MAX_AGENT_DELEGATED_CHILDREN + 1 }).success, false);
    const missingLimit = { ...made.agent };
    Reflect.deleteProperty(missingLimit, "maxDelegatedChildren");
    assert.equal(AgentDefinitionSchema.safeParse(missingLimit).success, false);
    assert.equal(addCustomAgent(emptyWorkspace(), { name: "Invalid", instructions: "", tools: ["delegate"], maxDelegatedChildren: 0 }, NOW).ok, false);
    const defaulted = addCustomAgent(emptyWorkspace(), { name: "Default manager", instructions: "", tools: ["delegate"] }, NOW);
    assert.equal(defaulted.ok, true);
    if (defaulted.ok) assert.equal(defaulted.agent.maxDelegatedChildren, MAX_AGENT_DELEGATED_CHILDREN);

    const legacy = { ...made.agent } as Partial<typeof made.agent>;
    delete legacy.maxDelegatedChildren;
    assert.equal(readFleet({ agents: [legacy] }).agents[0]?.maxDelegatedChildren, MAX_AGENT_DELEGATED_CHILDREN);
    assert.equal(readFleet({ agents: [{ ...made.agent, maxDelegatedChildren: 0 }] }).agents[0]?.maxDelegatedChildren, MAX_AGENT_DELEGATED_CHILDREN);
    assert.equal(readFleet({ agents: [{ ...made.agent, maxDelegatedChildren: "1" }] }).agents[0]?.maxDelegatedChildren, MAX_AGENT_DELEGATED_CHILDREN);

    const edited = editBot(made.ws, made.agent.id, { name: "Single-child manager edit", instructions: "Updated", tools: ["list_projects", "delegate"] });
    assert.equal(edited.ok, true);
    if (edited.ok) {
      assert.equal(edited.agent.maxDelegatedChildren, 1, "omitting a limit in a legacy editor draft does not reset the saved cap");
      const widened = editBot(edited.ws, edited.agent.id, { name: "Single-child manager edit", instructions: "Updated", tools: ["list_projects", "delegate"], maxDelegatedChildren: 2 });
      assert.equal(widened.ok, true);
      if (widened.ok) assert.equal(widened.agent.maxDelegatedChildren, 2);
    }

    const queued = enqueueRun(made.ws, made.agent.id, "Alpha and Beta", NOW);
    assert.equal(queued.ok, true);
    if (queued.ok) {
      assert.equal(queued.run.configuration?.maxDelegatedChildren, 1);
      assert.equal(queued.run.definition?.maxDelegatedChildren, 1);
      const restored = readFleet(queued.ws).runs[0]!;
      assert.equal(restored.configuration?.maxDelegatedChildren, 1);
      assert.equal(restored.definition?.maxDelegatedChildren, 1);

      const legacyAgent = { ...made.agent };
      Reflect.deleteProperty(legacyAgent, "maxDelegatedChildren");
      const legacyConfiguration = { ...queued.run.configuration! };
      Reflect.deleteProperty(legacyConfiguration, "maxDelegatedChildren");
      const legacyDefinition = { ...queued.run.definition! };
      Reflect.deleteProperty(legacyDefinition, "maxDelegatedChildren");
      const legacyRun = readFleet({
        ...queued.ws,
        agents: [legacyAgent],
        runs: [{ ...queued.run, configuration: legacyConfiguration, definition: legacyDefinition }],
      }).runs[0]!;
      assert.equal(legacyRun.configuration?.maxDelegatedChildren, MAX_AGENT_DELEGATED_CHILDREN);
      assert.equal(legacyRun.definition?.maxDelegatedChildren, MAX_AGENT_DELEGATED_CHILDREN);
    }
  });

  it("bounds and pins a per-agent model-call ceiling with safe legacy defaults", () => {
    const made = addCustomAgent(emptyWorkspace(), {
      name: "Budgeted model agent", instructions: "Use approved model steps only", tools: ["list_projects", "model"],
      chatProvider: "gemini", maxModelCalls: 0,
    }, NOW);
    assert.ok(made.ok);
    if (!made.ok) return;
    assert.equal(made.agent.maxModelCalls, 0);
    assert.equal(AgentDefinitionSchema.safeParse({ ...made.agent, maxModelCalls: -1 }).success, false);
    assert.equal(AgentDefinitionSchema.safeParse({ ...made.agent, maxModelCalls: MAX_AGENT_MODEL_CALLS + 1 }).success, false);
    const missing = { ...made.agent };
    Reflect.deleteProperty(missing, "maxModelCalls");
    assert.equal(AgentDefinitionSchema.safeParse(missing).success, false);
    assert.equal(addCustomAgent(emptyWorkspace(), { name: "Invalid cap", instructions: "", tools: ["model"], maxModelCalls: MAX_AGENT_MODEL_CALLS + 1 }, NOW).ok, false);

    const defaulted = addCustomAgent(emptyWorkspace(), { name: "Default cap", instructions: "", tools: ["model"] }, NOW);
    assert.ok(defaulted.ok);
    if (defaulted.ok) assert.equal(defaulted.agent.maxModelCalls, MAX_AGENT_MODEL_CALLS);
    const legacy = { ...made.agent } as Partial<typeof made.agent>;
    delete legacy.maxModelCalls;
    assert.equal(readFleet({ agents: [legacy] }).agents[0]?.maxModelCalls, MAX_AGENT_MODEL_CALLS);
    assert.equal(readFleet({ agents: [{ ...made.agent, maxModelCalls: -1 }] }).agents[0]?.maxModelCalls, MAX_AGENT_MODEL_CALLS);
    assert.equal(readFleet({ agents: [{ ...made.agent, maxModelCalls: "0" }] }).agents[0]?.maxModelCalls, MAX_AGENT_MODEL_CALLS);

    const edited = editBot(made.ws, made.agent.id, { name: "Budgeted model agent edit", instructions: "Updated", tools: ["list_projects", "model"] });
    assert.ok(edited.ok);
    if (!edited.ok) return;
    assert.equal(edited.agent.maxModelCalls, 0, "omitting the cap in an older draft preserves the saved value");
    const raised = editBot(edited.ws, edited.agent.id, { name: "Budgeted model agent edit", instructions: "Updated", tools: ["list_projects", "model"], maxModelCalls: 1 });
    assert.ok(raised.ok);
    if (!raised.ok) return;
    assert.equal(raised.agent.maxModelCalls, 1);

    const noModelGoal = enqueueRun(made.ws, made.agent.id, "List projects", NOW);
    assert.ok(noModelGoal.ok);
    if (!noModelGoal.ok) return;
    assert.equal(noModelGoal.run.configuration?.maxModelCalls, 0);
    assert.equal(noModelGoal.run.definition?.maxModelCalls, 0);
    const restored = readFleet(noModelGoal.ws).runs[0]!;
    assert.equal(restored.configuration?.maxModelCalls, 0);
    assert.equal(restored.definition?.maxModelCalls, 0);
    assert.equal(enqueueRun(made.ws, made.agent.id, "Analyze these notes", NOW).ok, false);

    const legacyConfiguration = { ...noModelGoal.run.configuration! };
    Reflect.deleteProperty(legacyConfiguration, "maxModelCalls");
    const legacyDefinition = { ...noModelGoal.run.definition! };
    Reflect.deleteProperty(legacyDefinition, "maxModelCalls");
    const legacyRun = readFleet({
      ...noModelGoal.ws,
      agents: [legacy],
      runs: [{ ...noModelGoal.run, configuration: legacyConfiguration, definition: legacyDefinition }],
    }).runs[0]!;
    assert.equal(legacyRun.configuration?.maxModelCalls, MAX_AGENT_MODEL_CALLS);
    assert.equal(legacyRun.definition?.maxModelCalls, MAX_AGENT_MODEL_CALLS);
  });

  it("validates one-use approvals, typed results, and unverified completion evidence", () => {
    assert.equal(RunApprovalSchema.safeParse(APPROVAL).success, true);
    assert.equal(RunApprovalSchema.safeParse({ ...APPROVAL, expiresAt: "not-a-date" }).success, false);
    assert.equal(RunApprovalSchema.safeParse({ ...APPROVAL, requestedAt: "not-a-date" }).success, false);
    assert.equal(RunApprovalSchema.safeParse({ ...APPROVAL, tool: "shell_exec" }).success, false);
    assert.equal(FleetStepResultSchema.safeParse(RESULT).success, true);
    assert.equal(FleetStepResultSchema.safeParse({ ...RESULT, text: "x".repeat(20_001) }).success, false);
    assert.equal(RunCompletionSchema.safeParse({ execution: "finished", objective: "unverified", evidence: ["step-1"] }).success, true);
    assert.equal(RunCompletionSchema.safeParse({ execution: "finished", objective: "verified", evidence: ["step-1"] }).success, false);
    assert.equal(AgentRunEvidenceSchema.safeParse({ version: 1, runId: "run-1", stepResults: [RESULT], verification: { state: "unverified", detail: "Provider output is not objective verification." } }).success, true);
    assert.equal(AgentRunEvidenceSchema.safeParse({ version: 1, runId: "another-run", stepResults: [RESULT] }).success, false);
    assert.equal(AgentRunEvidenceSchema.safeParse({ version: 1, runId: "run-1", stepResults: [{ ...RESULT, id: "run-1:step-1:alias", stepId: "step-1:alias" }] }).success, false);
    assert.equal(AgentRunEvidenceSchema.safeParse({ version: 1, runId: "run-1", stepResults: [RESULT, RESULT] }).success, false);
    assert.equal(AgentRunEvidenceSchema.safeParse({ version: 1, runId: "run-1", stepResults: [{ ...RESULT, tool: "shell_exec" }] }).success, false);
    const reconciledNotSent = { id: "operation-1", stepId: "step-1", state: "reconciled_not_sent", startedAt: NOW, finishedAt: NOW, reconciliation: { disposition: "confirmed_not_sent", at: NOW } };
    assert.equal(ExternalOperationEvidenceSchema.safeParse(reconciledNotSent).success, true);
    assert.equal(ExternalOperationEvidenceSchema.safeParse({ ...reconciledNotSent, reconciliation: { disposition: "confirmed_not_sent", at: "not-a-date" } }).success, false);
    assert.equal(ExternalOperationEvidenceSchema.safeParse({ ...reconciledNotSent, reconciliation: { disposition: "confirmed_dispatched_no_result", at: NOW } }).success, false);
    assert.equal(ExternalOperationEvidenceSchema.safeParse({ ...reconciledNotSent, reconciliation: undefined }).success, false);
  });

  it("enforces the task schema at enqueue and on persisted fleet reads", () => {
    const made = addAgentFromTemplate(emptyWorkspace(), "Personal assistant", NOW);
    assert.equal(made.ok, true);
    if (!made.ok) return;
    const tooDeep = enqueueRun(made.ws, made.agent.id, "Child without a parent", NOW, null, 2);
    assert.equal(tooDeep.ok, false);
    if (tooDeep.ok) return;
    const queued = enqueueRun(made.ws, made.agent.id, "List my projects", NOW);
    assert.equal(queued.ok, true);
    if (!queued.ok) return;
    assert.equal(AgentTaskRecordSchema.safeParse(queued.run).success, true);

    const raw = {
      agents: [made.agent, { ...made.agent, id: "bad-agent", tools: ["shell_exec"] }],
      runs: [{
        ...queued.run,
        pendingApproval: { ...APPROVAL, expiresAt: "not-a-date", state: "granted" },
        externalOperation: { id: "operation-1", stepId: "step-1", state: "claimed-by-unknown", startedAt: "" },
        plan: queued.run.plan.map((step, index) => index === 0 ? { ...step, unknownAuthority: true } : step),
        stepResults: [{ ...RESULT, id: `${queued.run.id}:step-1` }, { ...RESULT, id: "bad-result", status: "claimed" }],
        completion: { execution: "finished", objective: "verified", evidence: ["step-1"] },
      }],
    };
    const loaded = readFleet(raw);
    assert.equal(loaded.agents.length, 1);
    assert.equal(loaded.runs.length, 1);
    assert.equal(loaded.runs[0]?.pendingApproval, undefined);
    assert.equal(loaded.runs[0]?.externalOperation?.state, "unknown");
    assert.equal(hasUnresolvedRunOutcome(loaded.runs[0]!), true);
    assert.equal(loaded.runs[0]?.plan.length, 0);
    assert.equal(loaded.runs[0]?.stepResults?.length, 0, "step evidence cannot be retained without a valid plan to bind it to");
    assert.equal(loaded.runs[0]?.completion?.objective, "unverified");
  });

  it("retains only matching external reconciliation evidence and fences malformed outcomes", () => {
    const made = addAgentFromTemplate(emptyWorkspace(), "Personal assistant", NOW);
    if (!made.ok) throw new Error(made.error);
    const queued = enqueueRun(made.ws, made.agent.id, "List projects", NOW);
    if (!queued.ok) throw new Error(queued.error);
    const operation = { id: "operation-1", stepId: queued.run.plan[0]!.id, state: "reconciled_not_sent", startedAt: NOW, finishedAt: NOW, reconciliation: { disposition: "confirmed_not_sent", at: NOW } };
    const loaded = readFleet({ runs: [{ ...queued.run, externalOperation: operation }] }).runs[0]!;
    assert.equal(loaded.externalOperation?.state, "reconciled_not_sent");
    assert.equal(hasUnresolvedRunOutcome(loaded), false);
    const malformed = readFleet({ runs: [{ ...queued.run, externalOperation: { ...operation, reconciliation: { disposition: "confirmed_dispatched_no_result", at: NOW } } }] }).runs[0]!;
    assert.equal(malformed.externalOperation?.state, "unknown");
    assert.equal(hasUnresolvedRunOutcome(malformed), true);
    const invalidTimestamp = readFleet({ runs: [{ ...queued.run, externalOperation: { ...operation, reconciliation: { disposition: "confirmed_not_sent", at: "not-a-date" } } }] }).runs[0]!;
    assert.equal(invalidTimestamp.externalOperation?.state, "unknown");
    assert.equal(invalidTimestamp.externalOperation?.reconciliation, undefined);
    assert.equal(hasUnresolvedRunOutcome(invalidTimestamp), true);
  });
});
