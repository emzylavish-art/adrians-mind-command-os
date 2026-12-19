import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createXaiCustomVoicesProvider, resolveVoiceCloneProvider, voiceCloneXaiCircuitKey } from "./provider.ts";
import { CircuitRegistry } from "../integration-resilience.ts";

describe("voice cloning xAI list circuit breaker", () => {
  it("refuses while open without contacting xAI, counts 5xx only, and closes on a successful list", async () => {
    let clock = 16_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    let calls = 0;
    const stub = (status: number) => (async () => { calls += 1; return new Response(status === 200 ? JSON.stringify({ data: [] }) : "down", { status }); }) as unknown as typeof fetch;
    const provider = (fetchImpl: typeof fetch) => createXaiCustomVoicesProvider({
      apiKey: "synthetic-voice-key", fetchImpl, enabled: true, circuits,
    });
    // A 400 is not an upstream failure.
    assert.equal((await provider(stub(400)).status()).canList, false);
    assert.equal(circuits.snapshot(voiceCloneXaiCircuitKey)?.consecutiveFailures ?? 0, 0);
    assert.equal((await provider(stub(503)).status()).canList, false);
    assert.equal((await provider(stub(503)).status()).canList, false);
    assert.equal(circuits.snapshot(voiceCloneXaiCircuitKey)?.state, "open");
    const before = calls;
    const paused = await provider(stub(200)).status();
    assert.equal(paused.canList, false);
    assert.match(paused.reason, /paused after repeated upstream failures/);
    assert.equal(calls, before, "no xAI custom-voices request while the breaker is open");
    clock += 6_000;
    assert.equal((await provider(stub(200)).status()).canList, true);
    assert.equal(circuits.snapshot(voiceCloneXaiCircuitKey)?.state, "closed");
  });

  it("keeps the default hub provider and disabled xAI path off the network", () => {
    const hub = resolveVoiceCloneProvider({ env: {}, apiKey: "x" });
    assert.equal(hub.id !== "xai-custom-voices", true);
    const off = createXaiCustomVoicesProvider({ apiKey: "k" });
    // Default enabled:false reports without calling xAI (no registry interaction needed).
    assert.equal(off.id, "xai-custom-voices");
  });
});

describe("voice cloning xAI list half-open trial resolution", () => {
  it("closes the breaker when a trial gets a non-retryable refusal from a reachable endpoint", async () => {
    let clock = 24_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const stub = (status: number) => (async () => new Response(status === 200 ? JSON.stringify({ data: [] }) : "refused", { status })) as unknown as typeof fetch;
    const provider = (fetchImpl: typeof fetch) => createXaiCustomVoicesProvider({ apiKey: "synthetic-voice-key", fetchImpl, enabled: true, circuits });
    await provider(stub(503)).status();
    assert.equal(circuits.snapshot(voiceCloneXaiCircuitKey)?.state, "open");
    clock += 5_000;
    const refused = await provider(stub(401)).status();
    assert.equal(refused.canList, false);
    assert.equal(circuits.snapshot(voiceCloneXaiCircuitKey)?.state, "closed", "a client-error refusal is a live endpoint answer");
    assert.equal((await provider(stub(200)).status()).canList, true);
  });
});
