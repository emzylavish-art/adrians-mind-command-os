import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { workTaskStatus } from "../src/components/mind/work-task-status.ts";

test("Work panel labels the last reported task state without treating absence or errors as success", () => {
  const rows = [[undefined, "No Build task selected", "muted"], ["queued", "Last reported: queued", "active"], ["running", "Last reported: running", "active"], ["cancel_requested", "Last reported: cancellation requested", "attention"], ["cancelled", "Last reported: cancelled", "attention"], ["done", "Last reported: completed", "success"], ["error", "Last reported: error", "attention"], ["timeout", "Last reported: timed out", "attention"], ["unexpected", "Build task status unconfirmed", "attention"]];
  for (const [status, label, tone] of rows) assert.deepEqual(workTaskStatus(status), { label, tone });
});

test("Work panel displays task-specific status rather than a generic success icon", () => {
  const source = readFileSync(new URL("../src/components/mind/build-workspace.tsx", import.meta.url), "utf8");
  assert.match(source, /workTaskStatus\(job\?\.status\)/);
  assert.match(source, /data-testid="work-task-status"/);
  assert.doesNotMatch(source, /aria-label="Task settled"/);
});

test("handoff outcome only marks a terminal report complete or not complete", async () => {
  const { buildHandoffCompleted } = await import("../src/components/mind/work-task-status.ts");
  assert.equal(buildHandoffCompleted("done"), true);
  for (const status of ["error", "cancelled"]) assert.equal(buildHandoffCompleted(status), false);
  for (const status of [undefined, null, "queued", "running", "cancel_requested", "timeout", "unknown"]) assert.equal(buildHandoffCompleted(status), undefined);
});

test("only a complete successful direct ACP turn receipt reports completion", async () => {
  const { directBuildTurnCompleted } = await import("../src/components/mind/work-task-status.ts");
  const acp = { ok: true, executed: true, requestDispatched: true, sessionId: "session", operationId: "operation", mode: "default", processAlive: true, output: "result", outputComplete: true, toolReceipts: [], verification: { implementation: "unverified", checks: [] } };
  assert.equal(directBuildTurnCompleted(true, acp), true);
  for (const value of [null, {}, { ...acp, runtime: "session_created" }, { ...acp, jobId: "job" }, { ...acp, requestDispatched: false }, { ...acp, sessionId: "" }, { ...acp, outputComplete: undefined }, { ...acp, error: "failed" }, { ...acp, verification: {} }]) assert.equal(directBuildTurnCompleted(true, value), false);
  assert.equal(directBuildTurnCompleted(false, acp), false);
});
