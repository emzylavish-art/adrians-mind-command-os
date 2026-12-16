import assert from "node:assert/strict";
import test from "node:test";
import { exportEncryptedBrainBackup, verifyAndDecryptBrainBackup } from "./brain-export.ts";
import { detectWorkspaceContradictions } from "./contradiction-detector.ts";
import { forecastProjectMilestones } from "./goal-forecast.ts";
import { findNearDuplicateMemories, rankHybridDocuments } from "./hybrid-retrieval.ts";
import { applySignalFeedback, emptySignalFeedback, recordSignalFeedback } from "./signal-feedback.ts";
import type { Workspace } from "../types.ts";

function minimalWorkspace(overrides: Partial<Workspace> = {}): Workspace {
  return {
    projects: [],
    memories: [],
    chats: [],
    files: [],
    agents: [],
    schedules: [],
    ...overrides,
  } as unknown as Workspace;
}

test("Cycle 12: encrypted brain backup rejects tampered cipher parameters and excludes temporary chats", async () => {
  const ws = minimalWorkspace({
    chats: [
      { id: "keep", temporary: false, title: "Kept", messages: [] },
      { id: "drop", temporary: true, title: "Secret temp", messages: [] },
    ] as unknown as Workspace["chats"],
  });
  const backup = await exportEncryptedBrainBackup(ws, "correct-horse-battery");
  assert.equal(backup.stats.chats, 1);

  const badIter = await verifyAndDecryptBrainBackup({ ...backup, iterations: 1000 as 210000 }, "correct-horse-battery");
  assert.equal(badIter.ok, false);

  const ok = await verifyAndDecryptBrainBackup(backup, "correct-horse-battery");
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.workspace.chats.length, 1);
});

test("Cycle 12: hybrid retrieval & duplicate detection stay deterministic and handle NaN/empty edges", () => {
  const empty = rankHybridDocuments("   ", [], { limit: Number.NaN });
  assert.equal(empty.results.length, 0);

  const badVec = rankHybridDocuments("alpha", [{ id: "d1", text: "alpha note", embedding: [Number.NaN, 1] }], {
    queryEmbedding: [1, 0],
  });
  assert.equal(badVec.embeddingActive, false);

  const dups = findNearDuplicateMemories([
    { id: "b", text: "Always verify migration scripts before production deployment." },
    { id: "a", text: "Always verify migration scripts before production deployment." },
    { id: "empty", text: "   " },
    { id: "c", text: "Always verify migration scripts before production deployment." },
  ]);
  assert.equal(dups.length, 3);
  assert.equal(dups[0]!.similarity, 1);
});

test("Cycle 12: contradiction detector sorts shared terms, redacts secrets, and bounds limit", () => {
  const ws = minimalWorkspace({
    memories: [
      { id: "m1", archived: false, text: "Always enable nightly backups for billing database sk-1234567890abcdef1234567890abcdef" },
      { id: "m2", archived: false, text: "Never disable nightly backups for billing database" },
    ] as unknown as Workspace["memories"],
  });
  const alerts = detectWorkspaceContradictions(ws, 0);
  assert.equal(alerts.length, 1);
  assert.deepEqual(alerts[0]!.sharedTerms, [...alerts[0]!.sharedTerms].sort());
  assert.doesNotMatch(alerts[0]!.a.excerpt, /sk-1234567890/);
});

test("Cycle 12: goal forecast & signal feedback handle insufficient data, snooze expiry & bounds", () => {
  const ws = minimalWorkspace({
    projects: [
      {
        id: "p1",
        name: "Alpha",
        tasks: [
          { id: "t1", status: "done", updatedAt: "2026-12-10T00:00:00.000Z" },
          { id: "t2", status: "todo", updatedAt: "2026-12-11T00:00:00.000Z" },
        ],
      },
    ] as unknown as Workspace["projects"],
  });
  const [f] = forecastProjectMilestones(ws, { now: "2026-12-15T00:00:00.000Z", windowDays: Number.NaN });
  assert.equal(f?.confidence, "insufficient_data");
  assert.equal(f?.etaDaysLow, null);

  let store = emptySignalFeedback();
  store = recordSignalFeedback(store, { id: "sig-1", category: "schedule_risk" }, "snoozed", {
    now: "2026-12-01T00:00:00.000Z",
    snoozeDays: 5,
  });
  const opp = { id: "sig-1", category: "schedule_risk", score: { composite: 50 } } as unknown as Parameters<typeof applySignalFeedback>[0][number];
  assert.equal(applySignalFeedback([opp], store, "2026-12-03T00:00:00.000Z").suppressedCount, 1);
  assert.equal(applySignalFeedback([opp], store, "2026-12-10T00:00:00.000Z").suppressedCount, 0);
});
