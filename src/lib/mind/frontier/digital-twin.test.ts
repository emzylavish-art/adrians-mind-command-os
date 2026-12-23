import assert from "node:assert/strict";
import test from "node:test";
import { emptyWorkspace } from "../workspace.ts";
import { simulateWorkspaceTwin } from "./digital-twin.ts";

test("simulateWorkspaceTwin computes counterfactual diff without mutating input workspace", () => {
  const ws = {
    ...emptyWorkspace(),
    agents: [
      {
        id: "a1", name: "OpsBot", description: "", role: "ops", instructions: "", version: 1,
        tools: ["list_projects" as const], projectId: null, memory: "off" as const, maxSteps: 6, maxConcurrentRuns: 1, maxDelegatedChildren: 2, maxModelCalls: 8,
        approval: "ask" as const, archived: false, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ],
    schedules: [
      {
        id: "s1", name: "Tight poller", agentId: "a1", intervalMinutes: 5,
        nextRunAt: "2026-12-15T12:00:00.000Z", lastRunAt: null, enabled: true, lastError: "", overlapPolicy: "wait" as const,
        timeZone: "UTC", clockHour: null, clockMinute: null, leaseWorker: null, leaseUntil: null, lastStatus: "" as const,
      },
    ],
  };
  const snapshot = JSON.stringify(ws);

  const twin = simulateWorkspaceTwin(ws, {
    now: "2026-12-15T12:00:00.000Z",
    horizonHours: 2,
    interventions: [
      { kind: "reschedule_interval", scheduleId: "s1", intervalMinutes: 30 },
      { kind: "pause_schedule", scheduleId: "missing-id" },
    ],
  });

  assert.equal(JSON.stringify(ws), snapshot);
  assert.equal(twin.mutatedLiveWorkspace, false);
  assert.equal(twin.appliedInterventions, 1);
  assert.deepEqual(twin.ignoredInterventions, ["pause_schedule:missing-id"]);
  assert.ok(twin.baseline.queuedBackpressure > 0);
  assert.equal(twin.counterfactual.queuedBackpressure, 0);
  assert.ok(twin.delta.riskScore < 0);
  assert.equal(twin.baseline.tokenProjection.confidence, "insufficient_data");
  assert.equal(twin.baseline.tokenProjection.projectedTokens, null);
});

test("simulateWorkspaceTwin projects token usage only with >= 3 actual receipts and respects halt", () => {
  const mkUsage = (id: string, p: number, c: number) => ({
    id, chatId: "c1", at: "2026-12-15T10:00:00.000Z", model: "test", requestId: null,
    promptTokens: p, completionTokens: c, kind: "actual" as const,
  });
  const ws = {
    ...emptyWorkspace(),
    usage: [mkUsage("u1", 600, 400), mkUsage("u2", 700, 300), mkUsage("u3", 500, 500)],
    schedules: [
      {
        id: "s1", name: "Hourly digest", agentId: null, intervalMinutes: 60, nextRunAt: "2026-12-15T12:00:00.000Z", lastRunAt: null, enabled: true, lastError: "",
        timeZone: "UTC", clockHour: null, clockMinute: null, leaseWorker: null, leaseUntil: null, lastStatus: "" as const,
      },
    ],
  };

  const twin = simulateWorkspaceTwin(ws, {
    now: "2026-12-15T12:00:00.000Z",
    horizonHours: 2,
    dailyTokenBudget: 10_000,
    interventions: [{ kind: "toggle_halt", halted: true }],
  });

  assert.equal(twin.baseline.tokenProjection.confidence, "observed");
  assert.equal(twin.baseline.tokenProjection.avgTokensPerActualReceipt, 1000);
  assert.equal(twin.baseline.simulatedRuns, 3);
  assert.equal(twin.baseline.tokenProjection.projectedTokens, 3000);
  assert.equal(twin.counterfactual.simulatedRuns, 0);
  assert.equal(twin.counterfactual.blockedHalted, 3);
});
