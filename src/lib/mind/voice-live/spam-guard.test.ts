import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  allowCancel,
  beginFlight,
  createCancelBudget,
  createFlightGate,
  createTranscriptDedupe,
  endFlight,
  isCurrentFlight,
  MAX_RECONNECT_ATTEMPTS,
  nextReconnectDelayMs,
  secretNeedsRemint,
  MAX_TRANSCRIPT_DEDUPE_CHARS,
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

it("guards nullish/array state, corrupted counts/generations, non-string text, and fractional backoff (Cycle 673)", () => {
    assert.equal(beginFlight(null as unknown as ReturnType<typeof createFlightGate>), null);
    assert.equal(beginFlight([] as unknown as ReturnType<typeof createFlightGate>), null);
    assert.equal(isCurrentFlight(null as unknown as ReturnType<typeof createFlightGate>, 1), false);
    assert.doesNotThrow(() => endFlight([] as unknown as ReturnType<typeof createFlightGate>, 1));

    const corruptedGate = { inflight: false, generation: Number.NaN };
    const started = beginFlight(corruptedGate);
    assert.deepEqual(started, { generation: 1 });
    assert.equal(isCurrentFlight(corruptedGate, 1), true);
    assert.equal(isCurrentFlight(corruptedGate, 1.5), false);
    endFlight(corruptedGate, 1.5);
    assert.equal(corruptedGate.inflight, true);
    endFlight(corruptedGate, 1);
    assert.equal(corruptedGate.inflight, false);

    // Corrupted NaN count must not bypass the cancel budget
    const corruptedBudget = { windowStartMs: 1000, count: Number.NaN };
    assert.equal(allowCancel(corruptedBudget, 1050), true);
    assert.equal(corruptedBudget.count, 1);
    assert.equal(allowCancel(null as unknown as ReturnType<typeof createCancelBudget>, 1050), false);
    assert.equal(allowCancel([] as unknown as ReturnType<typeof createCancelBudget>, 1050), false);

    const dedupe = createTranscriptDedupe();
    assert.equal(shouldAcceptTranscript(null as unknown as ReturnType<typeof createTranscriptDedupe>, "hi", 1000), false);
    assert.equal(shouldAcceptTranscript(dedupe, 123 as unknown as string, 1000), false);

    assert.equal(nextReconnectDelayMs(1.9), 400);
    assert.equal(nextReconnectDelayMs(2.7), 800);
    assert.equal(nextReconnectDelayMs("2" as unknown as number), 400);
  });

  it("fails closed on frozen/hostile state objects, rolls back partial beginFlight, and rejects non-positive generations (Cycle 692)", () => {
    const frozenGate = Object.freeze({ inflight: false, generation: 0 });
    assert.equal(beginFlight(frozenGate), null);
    assert.doesNotThrow(() => endFlight(frozenGate, 1));
    assert.equal(isCurrentFlight(frozenGate, 0), false);
    assert.equal(isCurrentFlight(frozenGate, -1), false);

    // Non-positive generation cannot clear a corrupted zero-generation gate
    const zeroGate = { inflight: true, generation: 0 };
    endFlight(zeroGate, 0);
    assert.equal(zeroGate.inflight, true);

    // Partial write failure rolls back inflight so gate does not wedge
    const partialGate = { inflight: false };
    Object.defineProperty(partialGate, "generation", {
      get() {
        return 1;
      },
      set() {
        throw new Error("readonly generation");
      },
      enumerable: true,
    });
    assert.equal(beginFlight(partialGate as unknown as ReturnType<typeof createFlightGate>), null);
    assert.equal(partialGate.inflight, false);

    const hostileGate = Object.defineProperty({}, "generation", {
      get() {
        throw new Error("generation getter threw");
      },
    }) as unknown as ReturnType<typeof createFlightGate>;
    assert.equal(isCurrentFlight(hostileGate, 1), false);

    const frozenBudget = Object.freeze({ windowStartMs: 1000, count: 0 });
    assert.equal(allowCancel(frozenBudget, 1100), false);

    const frozenDedupe = Object.freeze({ last: "", atMs: 0 });
    assert.equal(shouldAcceptTranscript(frozenDedupe, "hello", 1000), false);
  });

  it("single-reads flipping budget.count, freezes beginFlight tokens, and normalizes -0 timestamps (Cycle 708)", () => {
    const gate = createFlightGate();
    const token = beginFlight(gate);
    assert.ok(token);
    assert.equal(Object.isFrozen(token), true);

    let countReads = 0;
    let storedCount = 0;
    const flippingBudget = {
      windowStartMs: 1000,
      get count(): number {
        countReads += 1;
        if (countReads > 1) throw new Error("budget.count read more than once");
        return storedCount;
      },
      set count(v: number) {
        storedCount = v;
      },
    };
    assert.equal(allowCancel(flippingBudget, 1200), true);
    assert.equal(countReads, 1);
    assert.equal(storedCount, 1);

    const b0 = createCancelBudget(-0);
    assert.equal(Object.is(b0.windowStartMs, 0), true);
    const d0 = createTranscriptDedupe();
    assert.equal(shouldAcceptTranscript(d0, "hello", -0), true);
    assert.equal(Object.is(d0.atMs, 0), true);
  });
  it("rejects oversized transcript dedupe inputs and rolls back partial budget/dedupe writes (Cycle 761)", () => {
    const dedupe = createTranscriptDedupe();
    assert.equal(shouldAcceptTranscript(dedupe, "a".repeat(MAX_TRANSCRIPT_DEDUPE_CHARS + 1), 1000), false);
    assert.equal(dedupe.last, "");
    assert.equal(dedupe.atMs, 0);

    // Partial dedupe write failure (atMs throws) rolls back last
    const partialDedupe = { last: "prev" };
    Object.defineProperty(partialDedupe, "atMs", {
      get() {
        return 100;
      },
      set() {
        throw new Error("readonly atMs");
      },
      enumerable: true,
    });
    assert.equal(shouldAcceptTranscript(partialDedupe as unknown as ReturnType<typeof createTranscriptDedupe>, "next", 5000), false);
    assert.equal(partialDedupe.last, "prev");

    // Partial budget write failure (count throws on window rollover) rolls back windowStartMs
    const partialBudget = { windowStartMs: 1000 };
    Object.defineProperty(partialBudget, "count", {
      get() {
        return 0;
      },
      set() {
        throw new Error("readonly count");
      },
      enumerable: true,
    });
    assert.equal(allowCancel(partialBudget as unknown as ReturnType<typeof createCancelBudget>, 10_000), false);
    assert.equal(partialBudget.windowStartMs, 1000);
  });
});
