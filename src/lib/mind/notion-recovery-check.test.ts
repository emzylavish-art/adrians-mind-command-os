import assert from "node:assert/strict";
import { test } from "node:test";
import { applyNotionRecoveryCheck, NOTION_CHECK_UNREACHABLE, visibleNotionCheck } from "./notion-recovery-check.ts";

const pending = { id: "recovery-a", pending: true, message: "Checking the saved operation…" };

test("a rejected Notion check clears pending and stays recoverable", () => {
  const next = applyNotionRecoveryCheck(pending, { id: "recovery-a", generation: 1 }, { id: "recovery-a", generation: 1 }, { ok: false });
  assert.deepEqual(next, { id: "recovery-a", pending: false, message: NOTION_CHECK_UNREACHABLE });
});

test("a current successful check replaces the pending message", () => {
  const next = applyNotionRecoveryCheck(
    pending,
    { id: "recovery-a", generation: 2 },
    { id: "recovery-a", generation: 2 },
    { ok: true, message: "Verified the saved write on the original Notion page." },
  );
  assert.equal(next?.pending, false);
  assert.equal(next?.message, "Verified the saved write on the original Notion page.");
});

test("an empty success is not shown as a blank healthy result", () => {
  const next = applyNotionRecoveryCheck(pending, { id: "recovery-a", generation: 1 }, { id: "recovery-a", generation: 1 }, { ok: true, message: "  " });
  assert.equal(next?.message, NOTION_CHECK_UNREACHABLE);
  assert.equal(next?.pending, false);
});

test("a late result after navigation or an owner change is ignored", () => {
  const staleGeneration = applyNotionRecoveryCheck(pending, { id: "recovery-a", generation: 1 }, { id: "recovery-a", generation: 2 }, { ok: true, message: "old account" });
  const staleId = applyNotionRecoveryCheck(pending, { id: "recovery-a", generation: 1 }, { id: "recovery-b", generation: 1 }, { ok: true, message: "other operation" });
  const gone = applyNotionRecoveryCheck(pending, { id: "recovery-a", generation: 1 }, null, { ok: false });
  assert.equal(staleGeneration, pending);
  assert.equal(staleId, pending);
  assert.equal(gone, pending);
});

test("a completed check remains visible after its recovery entry closes", () => {
  const done = { id: "recovery-a", pending: false, message: "Verified the saved write on the original Notion page." };
  assert.equal(visibleNotionCheck(done, null), done);
  assert.equal(visibleNotionCheck(pending, "recovery-b"), null);
  assert.equal(visibleNotionCheck(pending, "recovery-a"), pending);
});
