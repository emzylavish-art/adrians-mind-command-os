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
  secretNeedsRemint,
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

  it("recovers cleanly from backwards clock jumps and non-finite reconnect attempts", () => {
    const budget = createCancelBudget(10_000);
    for (let i = 0; i < 8; i++) assert.equal(allowCancel(budget, 10_000 + i), true);
    assert.equal(allowCancel(budget, 10_500), false);
    // Clock jumps backwards before windowStartMs -> resets window instead of locking budget
    assert.equal(allowCancel(budget, 5_000), true);

    const dedupe = createTranscriptDedupe();
    assert.equal(shouldAcceptTranscript(dedupe, "hello", 10_000), true);
    // Clock jumps backwards -> does not permanently suppress repeated speech
    assert.equal(shouldAcceptTranscript(dedupe, "hello", 5_000), true);

    assert.equal(nextReconnectDelayMs(Number.NaN), 400);
    assert.equal(nextReconnectDelayMs(Number.POSITIVE_INFINITY), 400);
    assert.equal(nextReconnectDelayMs(0), 400);
    assert.equal(nextReconnectDelayMs(99), 1600);
  });

  it("handles non-finite clocks/TTLs/skews safely without poisoning state", () => {
    const budget = createCancelBudget(Number.NaN);
    assert.equal(budget.windowStartMs, 0);
    assert.equal(allowCancel(budget, Number.NaN), false);
    assert.equal(Number.isFinite(budget.windowStartMs), true);
    assert.equal(allowCancel(budget, 5000), true);

    const dedupe = createTranscriptDedupe();
    assert.equal(shouldAcceptTranscript(dedupe, "hi", 1000, Number.NaN), true);
    assert.equal(shouldAcceptTranscript(dedupe, "hi", 1500, Number.NaN), false);
    assert.equal(shouldAcceptTranscript(dedupe, "hi", Number.NaN, 2000), false);
    assert.equal(shouldAcceptTranscript(dedupe, "next", Number.NaN, 2000), true);
    assert.equal(Number.isFinite(dedupe.atMs), true);

    assert.equal(secretNeedsRemint(Number.NaN, 1000), true);
    assert.equal(secretNeedsRemint(100_000, Number.NaN), true);
    assert.equal(secretNeedsRemint(100_000, 50_000, Number.NaN), false);
    assert.equal(secretNeedsRemint(100_000, 90_000, Number.NaN), true);
  });
});
