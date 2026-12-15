import assert from "node:assert/strict";
import test from "node:test";
import { emptyWorkspace } from "../workspace.ts";
import { simulateWorkspaceTwin } from "./digital-twin.ts";
import { buildWorkspaceKnowledgeGraph } from "./knowledge-graph.ts";
import { analyzeProjectGoalHealth, discoverPredictiveOpportunities, scoreOpportunity } from "./predictive-intelligence.ts";

test("analyzeProjectGoalHealth catches dependency cycles and computes critical path depth", () => {
  const cyc = analyzeProjectGoalHealth({
    id: "p1", name: "Cyclic Project", description: "", createdAt: "2026-12-01T00:00:00.000Z",
    tasks: [
      { id: "a", title: "A", status: "todo", dependsOn: ["b"], updatedAt: "2026-12-01T00:00:00.000Z" },
      { id: "b", title: "B", status: "todo", dependsOn: ["a"], updatedAt: "2026-12-01T00:00:00.000Z" },
    ],
  });
  assert.equal(cyc.cycles.length, 1);
  assert.deepEqual(cyc.blockedTaskIds.sort(), ["a", "b"]);

  const dag = analyzeProjectGoalHealth({
    id: "p2", name: "Linear DAG", description: "", createdAt: "2026-12-01T00:00:00.000Z",
    tasks: [
      { id: "t1", title: "Spec", status: "done", dependsOn: [], updatedAt: "2026-12-01T00:00:00.000Z" },
      { id: "t2", title: "Build", status: "doing", dependsOn: ["t1"], updatedAt: "2026-12-02T00:00:00.000Z" },
      { id: "t3", title: "Verify", status: "todo", dependsOn: ["t2"], updatedAt: "2026-12-03T00:00:00.000Z" },
    ],
  });
  assert.equal(dag.cycles.length, 0);
  assert.equal(dag.criticalPathDepth, 3);
  assert.deepEqual(dag.blockedTaskIds, ["t3"]);
  assert.equal(dag.completionPct, 33);
});

test("discoverPredictiveOpportunities surfaces failure clusters, cost velocity, overdue memory, and clamps NaN scores", () => {
  const mkUsage = (id: string, tokens: number, day: number) => ({
    id, chatId: "c1", at: `2026-12-0${day}T10:00:00.000Z`, model: "m", requestId: null,
    promptTokens: tokens, completionTokens: 0, kind: "actual" as const,
  });
  const ws = {
    ...emptyWorkspace(),
    projects: [{
      id: "p1", name: "Core", description: "", createdAt: "2026-12-01T00:00:00.000Z",
      tasks: [
        { id: "x", title: "X", status: "todo" as const, dependsOn: ["y"], updatedAt: "2026-12-01T00:00:00.000Z" },
        { id: "y", title: "Y", status: "todo" as const, dependsOn: ["x"], updatedAt: "2026-12-01T00:00:00.000Z" },
      ],
    }],
    runs: [
      { id: "r1", agentId: "a1", parentId: null, depth: 0, goal: "g1", state: "failed" as const, step: 1, maxSteps: 3, workerId: null, leaseUntil: null, approvedActions: [], plan: [], result: "", error: "boom", createdAt: "2026-12-10T00:00:00.000Z", updatedAt: "2026-12-10T00:00:00.000Z" },
      { id: "r2", agentId: "a1", parentId: null, depth: 0, goal: "g2", state: "failed" as const, step: 1, maxSteps: 3, workerId: null, leaseUntil: null, approvedActions: [], plan: [], result: "", error: "boom", createdAt: "2026-12-11T00:00:00.000Z", updatedAt: "2026-12-11T00:00:00.000Z" },
    ],
    usage: [mkUsage("u1", 100, 1), mkUsage("u2", 100, 2), mkUsage("u3", 100, 3), mkUsage("u4", 300, 4), mkUsage("u5", 300, 5), mkUsage("u6", 300, 6)],
    memories: [{
      id: "m1", scope: "global" as const, projectId: null, chatId: null, text: "Old rule", source: "owner",
      createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z", archived: false, versions: [],
      reviewAt: "2026-12-01T00:00:00.000Z",
    }],
  };
  const graph = buildWorkspaceKnowledgeGraph(ws);
  const twin = simulateWorkspaceTwin(ws, { now: "2026-12-15T12:00:00.000Z" });
  const report = discoverPredictiveOpportunities(ws, graph, twin, { now: "2026-12-15T12:00:00.000Z" });

  assert.equal(report.metrics.projectsWithCycles, 1);
  assert.ok(report.opportunities.some((o) => o.category === "goal_alignment" && o.severity === "critical"));
  assert.ok(report.opportunities.some((o) => o.category === "run_failure_cluster"));
  assert.ok(report.opportunities.some((o) => o.category === "cost_velocity"));
  assert.ok(report.opportunities.some((o) => o.category === "memory_hygiene"));
  assert.equal(scoreOpportunity({ value: Number.NaN, feasibility: 50, urgency: 50, confidence: 50, risk: Number.POSITIVE_INFINITY }).value, 0);
});
