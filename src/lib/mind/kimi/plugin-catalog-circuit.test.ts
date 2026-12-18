import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CircuitRegistry } from "../integration-resilience.ts";
import { kimiPluginCircuitKey } from "./plugin-catalog.server.ts";

describe("kimi plugin catalog circuit key", () => {
  it("scopes the breaker per owner and admits/reopens through the shared registry contract", () => {
    assert.equal(kimiPluginCircuitKey("owner-a"), "owner:owner-a:kimi:plugins");
    assert.notEqual(kimiPluginCircuitKey("owner-a"), kimiPluginCircuitKey("owner-b"));
    let clock = 1_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    const key = kimiPluginCircuitKey("owner-a");
    for (let i = 0; i < 2; i += 1) {
      const admitted = circuits.admit(key);
      assert.equal(admitted.allowed, true);
      circuits.failure(key, { status: 503 });
    }
    const open = circuits.admit(key);
    assert.equal(open.allowed, false);
    assert.ok(open.retryAt);
    assert.equal(circuits.snapshot(kimiPluginCircuitKey("owner-b")), undefined, "another owner is unaffected");
    clock += 6_000;
    assert.equal(circuits.admit(key).allowed, true, "half-open trial admitted after cooldown");
    circuits.success(key);
    assert.equal(circuits.snapshot(key)?.state, "closed");
  });
});
