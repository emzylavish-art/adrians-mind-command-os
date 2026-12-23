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
