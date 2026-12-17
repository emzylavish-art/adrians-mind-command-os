import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  allowCancel,
  beginFlight,
  createCancelBudget,
  createFlightGate,
  createTranscriptDedupe,
  endFlight,
  MAX_RECONNECT_ATTEMPTS,
  nextReconnectDelayMs,
  shouldAcceptTranscript,
} from "./spam-guard.ts";

describe("voice-live spam-guard", () => {
  it("single-flight blocks double start", () => {
    const gate = createFlightGate();
    const a = beginFlight(gate);
    assert.ok(a);
    assert.equal(beginFlight(gate), null);
    endFlight(gate, a!.generation);
    assert.ok(beginFlight(gate));
  });

  it("cancel budget caps barge-in spam", () => {
    const budget = createCancelBudget(1000);
    for (let i = 0; i < 8; i++) assert.equal(allowCancel(budget, 1000 + i), true);
    assert.equal(allowCancel(budget, 1500), false);
    assert.equal(allowCancel(budget, 1000 + 4000), true);
  });

  it("transcript dedupe drops empty and repeats", () => {
    const d = createTranscriptDedupe();
    assert.equal(shouldAcceptTranscript(d, "  "), false);
    assert.equal(shouldAcceptTranscript(d, "hello", 1000), true);
    assert.equal(shouldAcceptTranscript(d, "hello", 1500), false);
    assert.equal(shouldAcceptTranscript(d, "hello", 4000), true);
  });

  it("reconnect backoff grows and caps attempts constant", () => {
    assert.equal(MAX_RECONNECT_ATTEMPTS, 3);
    assert.ok(nextReconnectDelayMs(1) < nextReconnectDelayMs(2));
    assert.ok(nextReconnectDelayMs(2) < nextReconnectDelayMs(3));
  });

  it("reconnect backoff is jittered inside bounded, non-overlapping ranges", () => {
    const lowest = () => 0;
    const highest = () => 0.999999;
    for (let attempt = 1; attempt <= MAX_RECONNECT_ATTEMPTS; attempt++) {
      const nominal = 400 * 2 ** (attempt - 1);
      const min = nextReconnectDelayMs(attempt, { rng: lowest });
      const max = nextReconnectDelayMs(attempt, { rng: highest });
      assert.ok(min >= Math.round(nominal * 0.8) - 1, `attempt ${attempt} min ${min}`);
      assert.ok(max <= Math.round(Math.min(1600, nominal) * 1.2) + 1, `attempt ${attempt} max ${max}`);
      // Deterministic rng makes the delay reproducible.
      assert.equal(nextReconnectDelayMs(attempt, { rng: () => 0.5 }), Math.min(1600, nominal));
    }
    // Jitter never lets attempt 2 run earlier than attempt 1's slowest case.
    assert.ok(nextReconnectDelayMs(2, { rng: lowest }) >= nextReconnectDelayMs(1, { rng: highest }));
    // Out-of-range attempts clamp instead of producing NaN or unbounded waits.
    assert.equal(nextReconnectDelayMs(0, { rng: () => 0.5 }), 400);
    assert.ok(nextReconnectDelayMs(99, { rng: () => 0.5 }) <= 1600);
  });
});
