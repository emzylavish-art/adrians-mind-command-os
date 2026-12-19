import assert from "node:assert/strict";
import test from "node:test";
import { toolActivityLabel } from "./tool-activity-label.ts";

test("tool activity reports real pending and terminal states", () => {
  assert.equal(toolActivityLabel(["completed", "running"]), "Tools running");
  assert.equal(toolActivityLabel(["completed", "awaiting_confirmation"]), "Tools awaiting confirmation");
  assert.equal(toolActivityLabel(["completed", "queued"]), "Tools queued");
  assert.equal(toolActivityLabel(["failed", "running"]), "Tools running");
  assert.equal(toolActivityLabel(["completed", "failed"]), "Tool activity needs attention");
  assert.equal(toolActivityLabel(["timed_out"]), "Tool activity needs attention");
  assert.equal(toolActivityLabel(["cancelled"]), "Tool activity stopped");
  assert.equal(toolActivityLabel(["completed"]), "Tool activity completed");
  assert.equal(toolActivityLabel([]), "Tool activity");
  assert.equal(toolActivityLabel(["unknown"]), "Tool activity");
});
