import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BUILD_ACCEPTANCE_STEPS, runBuildEngineAcceptanceSequence } from "./build-acceptance.ts";
import { createPermissionCenterState } from "./permission-center.ts";

describe("Build Engine 10-step hosted acceptance sequence (Roadmap §3)", () => {
  it("runs all 10 steps end-to-end through the Permission Center and AI Hub router in explicit dry-run mode", async () => {
    const report = await runBuildEngineAcceptanceSequence();
    assert.equal(report.ok, true);
    assert.equal(report.hubMode, "dry-run");
    assert.equal(report.liveReplyProof.verified, false);
    assert.match(report.liveReplyProof.reason, /Dry-run mode/i);
    assert.equal(report.previewStatus, 200);
    assert.equal(report.deniedDeleteChecked, true);
    assert.equal(report.missingProviderCheck.status, "unavailable");
    assert.ok(report.permissionState.events.length >= 7);
    assert.match(report.detectedError, /SyntaxError|Unexpected token/i);
    assert.deepEqual(report.steps.map((s) => s.step), [...BUILD_ACCEPTANCE_STEPS]);
    assert.equal(report.steps.every((s) => s.ok), true);
  });

  it("executes a real live Grok probe when hubMode is live and fails closed without falling back to dry-run", async () => {
    await assert.rejects(
      () => runBuildEngineAcceptanceSequence({ hubMode: "live", xaiApiKey: "" }),
      /Live Grok AI Hub check failed/i,
    );

    const liveReport = await runBuildEngineAcceptanceSequence({
      hubMode: "live",
      xaiApiKey: "xai-test-key-never-leaked",
      xaiFetchImpl: async () => Response.json({
        model: "grok-4.20-0309-non-reasoning",
        choices: [{ message: { content: "OK" } }],
      }),
    });
    assert.equal(liveReport.ok, true);
    assert.equal(liveReport.hubMode, "live");
    assert.equal(liveReport.liveReplyProof.verified, true);
    assert.equal(liveReport.liveReplyProof.httpStatus, 200);
    assert.equal(liveReport.liveReplyProof.preview, "OK");
    assert.doesNotMatch(JSON.stringify(liveReport.liveReplyProof), /xai-test-key-never-leaked/);
  });

  it("refuses to run the sequence when the emergency stop is on", async () => {
    await assert.rejects(
      () => runBuildEngineAcceptanceSequence({ permissionState: createPermissionCenterState({ emergencyStopOn: true }) }),
      /Emergency stop/i,
    );
  });
});
