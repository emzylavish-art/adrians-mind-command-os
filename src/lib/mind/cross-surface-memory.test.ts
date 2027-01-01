import assert from "node:assert/strict";
import test from "node:test";
import { buildCrossSurfaceMemorySnapshot } from "./cross-surface-memory.ts";
import type { Workspace } from "./types.ts";

test("buildCrossSurfaceMemorySnapshot aggregates non-temporary chats, files, and runs and respects query", () => {
  const ws = {
    chats: [
      {
        id: "c1",
        title: "Colab GPU plan",
        updatedAt: "2027-01-01T10:00:00Z",
        messages: [{ id: "m1", role: "user", content: "Host Ollama on Colab T4", at: "2027-01-01T10:00:00Z" }],
      },
      {
        id: "c2",
        title: "Temp secret chat",
        temporary: true,
        updatedAt: "2027-01-01T11:00:00Z",
        messages: [{ id: "m2", role: "user", content: "Colab temporary", at: "2027-01-01T11:00:00Z" }],
      },
    ],
    files: [
      { id: "f1", name: "colab-notes.md", text: "Tunnel token setup for Colab", bytes: 28, projectId: null, updatedAt: "2027-01-01T09:00:00Z" },
    ],
    runs: [
      { id: "r1", goal: "Verify Colab notebook", state: "completed", result: "nbformat 4 valid", updatedAt: "2027-01-01T08:00:00Z" },
    ],
  } as unknown as Partial<Workspace>;

  const snap = buildCrossSurfaceMemorySnapshot(ws, "colab", 6);
  assert.equal(snap.counts.chats, 1);
  assert.equal(snap.counts.files, 1);
  assert.equal(snap.counts.runs, 1);
  assert.equal(snap.counts.total, 3);
  assert.equal(snap.items.length, 3);
  assert.match(snap.promptContext, /\[CHAT\] Colab GPU plan/);
  assert.doesNotMatch(snap.promptContext, /Temp secret chat/);
  assert.ok(snap.promptContext.length <= 4000);
});
