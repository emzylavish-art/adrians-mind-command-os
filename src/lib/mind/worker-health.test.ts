import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { interpretWorkerHealth, type WorkerFile } from "./worker-health.ts";

const NOW = Date.parse("2026-12-16T12:00:00.000Z");
const FRESH = "2026-12-16T11:59:30.000Z";

describe("worker runtime readiness", () => {
  it("rejects a future heartbeat as current runtime evidence", () => {
    const result = interpretWorkerHealth({
      source: "local_schedule_worker",
      running: true,
      heartbeatAt: new Date(NOW + 600_000).toISOString(),
    }, NOW, 90_000);
    assert.equal(result.state, "offline");
    assert.equal(result.runtimeReady, false);
  });

  it("reports fresh local schedule-worker liveness without claiming connectivity", () => {
    const result = interpretWorkerHealth({ source: "local_schedule_worker", running: true, heartbeatAt: FRESH }, NOW, 90_000);
    assert.equal(result.state, "local");
    assert.equal(result.source, "local_schedule_worker");
    assert.equal(result.runtimeReady, true);
    assert.equal(result.configurationReadiness, "not_checked");
    assert.equal(result.serviceConnectivity, "not_checked");
    assert.match(result.detail, /local schedule-worker heartbeat/i);
  });

  it("reports fresh shared persistent-worker liveness separately from local runtime", () => {
    const result = interpretWorkerHealth({ source: "shared_persistent_worker", running: true, heartbeatAt: FRESH }, NOW, 90_000);
    assert.equal(result.state, "shared");
    assert.equal(result.source, "shared_persistent_worker");
    assert.equal(result.runtimeReady, true);
    assert.equal(result.configurationReadiness, "not_checked");
    assert.equal(result.serviceConnectivity, "not_checked");
    assert.match(result.detail, /physical host location is not verified/i);
  });

  it("does not trust legacy hosted/local flags without server-assigned provenance", () => {
    const claimed = {
      running: true,
      heartbeatAt: FRESH,
      hosted: true,
      localOnly: false,
      mode: "persistent-shared-postgres",
    } satisfies WorkerFile;
    const result = interpretWorkerHealth(claimed, NOW, 90_000);
    assert.equal(result.state, "offline");
    assert.equal(result.source, "unknown");
    assert.equal(result.runtimeReady, false);
  });

  it("reports invalid, stale, stopped, and missing heartbeats as not ready", () => {
    const invalid = interpretWorkerHealth({ source: "local_schedule_worker", running: true, heartbeatAt: "not-a-timestamp" }, NOW, 90_000);
    const stale = interpretWorkerHealth({ source: "shared_persistent_worker", running: true, heartbeatAt: "2026-12-16T11:00:00.000Z" }, NOW, 90_000);
    const stopped = interpretWorkerHealth({ source: "local_schedule_worker", running: false, heartbeatAt: FRESH }, NOW, 90_000);
    const missing = interpretWorkerHealth(null, NOW, 90_000);
    for (const result of [invalid, stale, stopped, missing]) {
      assert.equal(result.state, "offline");
      assert.equal(result.runtimeReady, false);
      assert.equal(result.serviceConnectivity, "not_checked");
    }
  });
});
