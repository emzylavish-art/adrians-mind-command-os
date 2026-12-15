import assert from "node:assert/strict";
import test from "node:test";
import { emptyWorkspace } from "../workspace.ts";
import {
  applySignalFeedback,
  detectWorkspaceContradictions,
  emptySignalFeedback,
  exportEncryptedBrainBackup,
  findNearDuplicateMemories,
  forecastProjectMilestones,
  rankHybridDocuments,
  recordSignalFeedback,
  runGoldenEvalSuite,
  verifyAndDecryptBrainBackup,
} from "./index.ts";

test("rankHybridDocuments ranks lexical + trigram matches and enables vector fusion when provided", () => {
  const docs = [
    { id: "d1", title: "Migration", text: "Apply router classification schema migration safely", embedding: [0.9, 0.1] },
    { id: "d2", title: "Voice", text: "Configure audio microphone barge-in latency", embedding: [0.1, 0.9] },
    { id: "d3", title: "Dup", text: "Apply router classification schema migration safely" },
  ];
  const lex = rankHybridDocuments("router migration", docs);
  assert.equal(lex.embeddingActive, false);
  assert.ok(lex.results[0]!.id === "d1" || lex.results[0]!.id === "d3");

  const vec = rankHybridDocuments("audio", docs, { queryEmbedding: [0.05, 0.95] });
  assert.equal(vec.embeddingActive, true);
  assert.equal(vec.results[0]!.id, "d2");

  const dups = findNearDuplicateMemories(docs, 0.85);
  assert.equal(dups.length, 1);
  assert.equal(dups[0]!.aId, "d1");
  assert.equal(dups[0]!.bId, "d3");
});

test("detectWorkspaceContradictions flags opposite polarity rules on shared entities", () => {
  const now = "2026-12-15T12:00:00.000Z";
  const ws = {
    ...emptyWorkspace(),
    memories: [
      { id: "m1", scope: "global" as const, projectId: null, chatId: null, text: "Always enable caching for weather API responses.", source: "owner", createdAt: now, updatedAt: now, archived: false, versions: [] },
      { id: "m2", scope: "global" as const, projectId: null, chatId: null, text: "Disable caching for weather API responses immediately.", source: "owner", createdAt: now, updatedAt: now, archived: false, versions: [] },
    ],
  };
  const alerts = detectWorkspaceContradictions(ws);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]!.polarityPair, "enable vs disable");
  assert.ok(alerts[0]!.sharedTerms.includes("caching"));
});

test("signal feedback suppresses dismissed/snoozed items and boosts accepted category", () => {
  const opps = [
    { id: "s1", category: "run_failure_cluster" as const, severity: "warn" as const, title: "A", summary: "", recommendedAction: "", evidenceIds: [], score: { value: 50, feasibility: 50, urgency: 50, confidence: 50, risk: 10, composite: 50 } },
    { id: "s2", category: "memory_hygiene" as const, severity: "info" as const, title: "B", summary: "", recommendedAction: "", evidenceIds: [], score: { value: 45, feasibility: 50, urgency: 40, confidence: 50, risk: 5, composite: 48 } },
    { id: "s3", category: "cost_velocity" as const, severity: "warn" as const, title: "C", summary: "", recommendedAction: "", evidenceIds: [], score: { value: 80, feasibility: 50, urgency: 80, confidence: 80, risk: 20, composite: 80 } },
  ];
  let store = emptySignalFeedback();
  store = recordSignalFeedback(store, opps[2]!, "dismissed", { now: "2026-12-15T12:00:00.000Z" });
  store = recordSignalFeedback(store, opps[1]!, "accepted", { now: "2026-12-15T12:00:00.000Z" });
  store = recordSignalFeedback(store, opps[0]!, "snoozed", { now: "2026-12-15T12:00:00.000Z", snoozeDays: 3 });

  const applied = applySignalFeedback(opps, store, "2026-12-15T13:00:00.000Z");
  assert.equal(applied.suppressedCount, 2);
  assert.equal(applied.visible.length, 1);
  assert.equal(applied.visible[0]!.id, "s2");
  assert.equal(applied.visible[0]!.score.composite, 54);
});

test("forecastProjectMilestones withholds ETA under 2 completed tasks and projects observed range otherwise", () => {
  const ws = {
    ...emptyWorkspace(),
    projects: [
      {
        id: "p-low", name: "Low data", description: "", createdAt: "2026-12-01T00:00:00.000Z",
        tasks: [
          { id: "t1", title: "Done 1", status: "done" as const, dependsOn: [], updatedAt: "2026-12-14T00:00:00.000Z" },
          { id: "t2", title: "Open 1", status: "todo" as const, dependsOn: [], updatedAt: "2026-12-14T00:00:00.000Z" },
        ],
      },
      {
        id: "p-obs", name: "Observed", description: "", createdAt: "2026-12-01T00:00:00.000Z",
        tasks: [
          { id: "t3", title: "D1", status: "done" as const, dependsOn: [], updatedAt: "2026-12-10T00:00:00.000Z" },
          { id: "t4", title: "D2", status: "done" as const, dependsOn: [], updatedAt: "2026-12-12T00:00:00.000Z" },
          { id: "t5", title: "Open A", status: "doing" as const, dependsOn: [], updatedAt: "2026-12-14T00:00:00.000Z" },
          { id: "t6", title: "Open B", status: "todo" as const, dependsOn: [], updatedAt: "2026-12-14T00:00:00.000Z" },
        ],
      },
    ],
  };
  const forecasts = forecastProjectMilestones(ws, { now: "2026-12-15T12:00:00.000Z", windowDays: 14 });
  assert.equal(forecasts[0]!.confidence, "insufficient_data");
  assert.equal(forecasts[0]!.etaDaysLow, null);
  assert.equal(forecasts[1]!.confidence, "observed");
  assert.ok((forecasts[1]!.etaDaysLow ?? 0) >= 1 && (forecasts[1]!.etaDaysHigh ?? 0) > (forecasts[1]!.etaDaysLow ?? 0));
});

test("runGoldenEvalSuite scores routes, secret leaks, citations, latency, and cost", () => {
  const report = runGoldenEvalSuite(
    [
      { id: "c1", label: "Safe routed answer", expectedRoute: "research", requiredTerms: ["source"], requireCitations: true, maxLatencyMs: 2000, maxCostMicros: 500 },
      { id: "c2", label: "Leaked key", forbiddenTerms: ["password"] },
    ],
    [
      { caseId: "c1", route: "research", text: "Verified via primary source.", citationsCount: 2, latencyMs: 420, costMicros: 120 },
      { caseId: "c2", route: "chat", text: "sk-supersecret123456 password" },
    ],
  );
  assert.equal(report.total, 2);
  assert.equal(report.passed, 1);
  assert.equal(report.failed, 1);
  assert.equal(report.passRatePct, 50);
});

test("exportEncryptedBrainBackup round-trips AES-GCM encrypted payload and rejects bad passphrase", async () => {
  const now = "2026-12-15T12:00:00.000Z";
  const ws = {
    ...emptyWorkspace(),
    projects: [{ id: "p1", name: "Core", description: "Main", createdAt: now, tasks: [] }],
    chats: [
      { id: "c1", title: "Saved", projectId: "p1", agentId: undefined, memory: "on" as const, autonomy: "ask" as const, retrievalLog: [], createdAt: now, updatedAt: now, messages: [], temporary: false },
      { id: "c2", title: "Temp secret", projectId: null, agentId: undefined, memory: "off" as const, autonomy: "ask" as const, retrievalLog: [], createdAt: now, updatedAt: now, messages: [], temporary: true },
    ],
  };
  const backup = await exportEncryptedBrainBackup(ws, "correct-horse-battery-staple");
  assert.equal(backup.stats.chats, 1);
  assert.equal(backup.ciphertextBase64.includes("Temp secret"), false);

  const bad = await verifyAndDecryptBrainBackup(backup, "wrong-passphrase-123");
  assert.equal(bad.ok, false);

  const good = await verifyAndDecryptBrainBackup(backup, "correct-horse-battery-staple");
  assert.equal(good.ok, true);
  if (good.ok) {
    assert.equal(good.workspace.chats.length, 1);
    assert.equal(good.workspace.projects[0]!.name, "Core");
  }
});
