import assert from "node:assert/strict";
import test from "node:test";
import { emptyWorkspace } from "../workspace.ts";
import {
  buildWorkspaceKnowledgeGraph,
  findShortestPath,
  nodeKey,
  traceNeighborhood,
} from "./knowledge-graph.ts";

test("buildWorkspaceKnowledgeGraph links entities, excludes temporary chats, and detects cross-project bridges", () => {
  const base = emptyWorkspace();
  const ws = {
    ...base,
    projects: [
      {
        id: "p1",
        name: "Autonomous Trading Desk",
        description: "Backtesting telemetry liquidity latency alerts pipeline",
        createdAt: "2026-12-01T00:00:00.000Z",
        tasks: [
          { id: "t1", title: "Wire telemetry feed", status: "done" as const, dependsOn: [], updatedAt: "2026-12-02T00:00:00.000Z" },
          { id: "t2", title: "Verify latency alerts", status: "doing" as const, dependsOn: ["t1"], updatedAt: "2026-12-03T00:00:00.000Z" },
        ],
      },
      {
        id: "p2",
        name: "Operations Telemetry Hub",
        description: "Telemetry latency alerts dashboards pipeline observability",
        createdAt: "2026-12-01T00:00:00.000Z",
      },
    ],
    agents: [
      {
        id: "a1",
        name: "Analyst",
        description: "Reads telemetry",
        role: "analyst",
        instructions: "",
        version: 1,
        tools: ["search_notes" as const],
        projectId: "p1",
        memory: "on" as const,
        maxSteps: 4,
        maxConcurrentRuns: 1,
        maxDelegatedChildren: 2,
        maxModelCalls: 8,
        approval: "ask" as const,
        archived: false,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ],
    memories: [
      {
        id: "m1",
        scope: "project" as const,
        projectId: "p1",
        chatId: null,
        text: "Bearer sk-supersecret123456 should be redacted",
        source: "owner",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-02T00:00:00.000Z",
        archived: false,
        versions: [],
      },
      {
        id: "m2",
        scope: "project" as const,
        projectId: "p1",
        chatId: null,
        text: "Updated latency alert threshold policy",
        source: "owner",
        createdAt: "2026-12-03T00:00:00.000Z",
        updatedAt: "2026-12-03T00:00:00.000Z",
        archived: false,
        supersedesIds: ["m1"],
        versions: [],
      },
    ],
    chats: [
      {
        id: "c1",
        title: "Latency review",
        memory: "on" as const,
        temporary: false,
        autonomy: "ask" as const,
        projectId: "p1",
        retrievalLog: [],
        messages: [{ id: "msg1", role: "assistant" as const, content: "ok", at: "2026-12-04T00:00:00.000Z", memoryUsedIds: ["m2"] }],
      },
      {
        id: "c-temp",
        title: "Private scratchpad",
        memory: "off" as const,
        temporary: true,
        autonomy: "ask" as const,
        projectId: "p1",
        retrievalLog: [],
        messages: [],
      },
    ],
    schedules: [
      {
        id: "s1",
        name: "Orphan job",
        agentId: "missing-agent",
        intervalMinutes: 60,
        nextRunAt: "2026-12-15T12:00:00.000Z",
        lastRunAt: null,
        enabled: true,
        lastError: "",
        timeZone: "UTC",
        clockHour: null,
        clockMinute: null,
        leaseWorker: null,
        leaseUntil: null,
        lastStatus: "" as const,
      },
    ],
  };

  const graph = buildWorkspaceKnowledgeGraph(ws);
  assert.equal(graph.stats.excludedTemporaryChats, 1);
  assert.equal(graph.nodes.some((n) => n.entityId === "c-temp"), false);

  const memNode = graph.nodes.find((n) => n.id === nodeKey("memory", "m1"));
  assert.ok(memNode);
  assert.equal(memNode.label.includes("sk-supersecret123456"), false);

  assert.ok(graph.bridges.length >= 1);
  assert.ok(graph.bridges[0]!.sharedConcepts.includes("telemetry"));
  assert.ok(graph.orphans.some((o) => o.kind === "schedule" && o.severity === "warn"));

  const path = findShortestPath(
    graph,
    nodeKey("chat", "c1"),
    nodeKey("memory", "m1"),
    new Set(["uses_memory", "supersedes"]),
  );
  assert.equal(path.found, true);
  assert.deepEqual(path.nodeIds, [nodeKey("chat", "c1"), nodeKey("memory", "m2"), nodeKey("memory", "m1")]);

  const neighborhood = traceNeighborhood(graph, nodeKey("project", "p1"), 1, 10);
  assert.ok(neighborhood.nodes.length >= 4);
  assert.ok(neighborhood.edges.length >= 3);
});
