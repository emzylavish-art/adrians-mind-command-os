import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BUILD_ACCEPTANCE_STEPS, runBuildEngineAcceptanceSequence } from "./build-acceptance.ts";
import { createPermissionCenterState } from "./permission-center.ts";

describe("Build Engine 10-step hosted acceptance sequence (Roadmap §3)", () => {
  it("runs all 10 steps end-to-end through the Permission Center and AI Hub router", async () => {
    const report = await runBuildEngineAcceptanceSequence();
    assert.equal(report.ok, true);
    assert.equal(report.previewStatus, 200);
    assert.equal(report.deniedDeleteChecked, true);
    assert.equal(report.missingProviderCheck.status, "unavailable");
    assert.ok(report.permissionState.events.length >= 7);
    assert.match(report.detectedError, /SyntaxError|Unexpected token/i);
    assert.deepEqual(report.steps.map((s) => s.step), [...BUILD_ACCEPTANCE_STEPS]);
    assert.equal(report.steps.every((s) => s.ok), true);
  });

  it("refuses to run the sequence when the emergency stop is on", async () => {
    await assert.rejects(
      () => runBuildEngineAcceptanceSequence({ permissionState: createPermissionCenterState({ emergencyStopOn: true }) }),
      /Emergency stop/i,
    );
  });
});
