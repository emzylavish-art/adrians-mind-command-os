import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createWorkerLoop } from "./worker-loop.ts";
import { interpretWorkerHealth } from "./worker-health.ts";

describe("worker loop", () => {
  it("runs passes one at a time and stops without another pass", async () => {
    let running = 0;
    let maxRunning = 0;
    const logs: string[] = [];
    const loop = createWorkerLoop({
      log: (event) => logs.push(event),
      runPass: async () => {
        running += 1;
        maxRunning = Math.max(maxRunning, running);
        await new Promise((resolve) => setTimeout(resolve, 20));
        running -= 1;
      },
    });
    const first = loop.iteration();
    const extra = await loop.iteration();
    assert.equal(extra, "overlapped");
    assert.equal(await first, "ran");
    assert.equal(maxRunning, 1);
    loop.stop();
    assert.equal(await loop.iteration(), "stopped");
    assert.equal(loop.passes, 1);
    assert.deepEqual(logs, ["overlap", "pass", "shutdown"]);
  });

  it("uses trusted source-specific freshness and ignores self-reported hosting flags", () => {
    const now = Date.parse("2026-04-01T12:00:00.000Z");
    const fresh = interpretWorkerHealth({ source: "local_schedule_worker", running: true, heartbeatAt: "2026-04-01T11:59:30.000Z" }, now, 60_000);
    assert.equal(fresh.state, "local");
    assert.equal(fresh.runtimeReady, true);
    const shared = interpretWorkerHealth({ source: "shared_persistent_worker", running: true, heartbeatAt: "2026-04-01T11:59:30.000Z" }, now, 60_000);
    assert.equal(shared.state, "shared");
    assert.equal(shared.runtimeReady, true);
    const untrusted = interpretWorkerHealth({ running: true, heartbeatAt: "2026-04-01T11:59:30.000Z", hosted: true }, now, 60_000);
    assert.equal(untrusted.state, "offline");
    const stale = interpretWorkerHealth({ source: "local_schedule_worker", running: true, heartbeatAt: "2026-04-01T11:00:00.000Z" }, now, 60_000);
    assert.equal(stale.state, "offline");
    const oneShot = interpretWorkerHealth({ source: "local_schedule_worker", running: false, heartbeatAt: "2026-04-01T11:59:30.000Z" }, now, 60_000);
    assert.equal(oneShot.state, "offline");
    assert.equal(interpretWorkerHealth(null, now, 60_000).runtimeReady, false);
  });
});
