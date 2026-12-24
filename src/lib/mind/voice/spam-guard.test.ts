import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CANCEL_BUDGET_MAX,
  allowCancel,
  allTracksEnded,
  beginFlight,
  completeSpeak,
  createCancelBudget,
  createFlightGate,
  createSpeakQueue,
  createTranscriptDedupe,
  endFlight,
  enqueueSpeak,
  isCurrentFlight,
  nextMuteState,
  secretNeedsRemint,
  shouldAcceptTranscript,
} from "./spam-guard.ts";

describe("spam-guard flight", () => {
  it("single-flights overlapping opens", () => {
    const g = createFlightGate();
    const a = beginFlight(g);
    assert.ok(a);
    assert.equal(beginFlight(g), null);
    endFlight(g, a!.generation);
    assert.ok(beginFlight(g));
  });

  it("recovers from corrupted generation and rejects non-finite/zero flight ids", () => {
    const g = createFlightGate();
    g.generation = Number.NaN;
    const a = beginFlight(g);
    assert.deepEqual(a, { generation: 1 });
    assert.equal(isCurrentFlight(g, 1), true);
    assert.equal(isCurrentFlight(g, Number.NaN), false);
    assert.equal(isCurrentFlight(g, 0), false);
    endFlight(g, Number.NaN);
    assert.equal(g.inflight, true);
    endFlight(g, 1);
    assert.equal(g.inflight, false);
  });
});

describe("spam-guard mute/cancel", () => {
  it("mute spam is idempotent", () => {
    assert.deepEqual(nextMuteState(false, false), { changed: false, muted: false });
    assert.deepEqual(nextMuteState(false, true), { changed: true, muted: true });
    assert.deepEqual(nextMuteState(true, true), { changed: false, muted: true });
  });

  it("caps cancels per window", () => {
    const b = createCancelBudget(1000);
    for (let i = 0; i < CANCEL_BUDGET_MAX; i++) assert.equal(allowCancel(b, 1000 + i), true);
    assert.equal(allowCancel(b, 1500), false);
    assert.equal(allowCancel(b, 1000 + 4000), true);
  });

  it("recovers cancel budget on non-finite timestamps or backwards clock jumps", () => {
    const b = createCancelBudget(Number.NaN);
    assert.equal(Number.isFinite(b.windowStartMs), true);
    b.windowStartMs = 5000;
    b.count = CANCEL_BUDGET_MAX;
    assert.equal(allowCancel(b, 4000), true);
    assert.equal(b.windowStartMs, 4000);
    assert.equal(b.count, 1);
    b.windowStartMs = Number.NaN;
    b.count = CANCEL_BUDGET_MAX;
    assert.equal(allowCancel(b, 6000), true);
    assert.equal(b.windowStartMs, 6000);
  });
});

describe("spam-guard transcript/speak/secret", () => {
  it("dedupes identical transcripts within TTL", () => {
    const d = createTranscriptDedupe();
    assert.equal(shouldAcceptTranscript(d, "hello", 1000), true);
    assert.equal(shouldAcceptTranscript(d, "hello", 1500), false);
    assert.equal(shouldAcceptTranscript(d, "hello", 4000), true);
    assert.equal(shouldAcceptTranscript(d, "  ", 5000), false);
  });

  it("handles backwards clock jumps and non-finite TTL in transcript dedupe", () => {
    const d = createTranscriptDedupe();
    assert.equal(shouldAcceptTranscript(d, "ping", 5000), true);
    assert.equal(shouldAcceptTranscript(d, "ping", 4000), true);
    assert.equal(shouldAcceptTranscript(d, "ping", 4500, Number.NaN), false);
    assert.equal(shouldAcceptTranscript(d, "ping", 4500, -100), true);
  });

  it("queues overlapping speaks without double-start or duplicate pending", () => {
    const q = createSpeakQueue();
    assert.equal(enqueueSpeak(q, "a"), "start");
    assert.equal(enqueueSpeak(q, "a"), "ignore");
    assert.equal(enqueueSpeak(q, "b"), "replace_pending");
    assert.equal(enqueueSpeak(q, "b"), "ignore");
    assert.equal(completeSpeak(q), "b");
    assert.equal(completeSpeak(q), null);
  });

  it("remints near expiry and fails closed on non-finite timestamps or skew", () => {
    assert.equal(secretNeedsRemint(0, 1000), true);
    assert.equal(secretNeedsRemint(20_000, 1000, 15_000), false);
    assert.equal(secretNeedsRemint(20_000, 10_000, 15_000), true);
    assert.equal(secretNeedsRemint(Number.POSITIVE_INFINITY, 1000, 15_000), true);
    assert.equal(secretNeedsRemint(20_000, Number.NaN, 15_000), true);
    assert.equal(secretNeedsRemint(20_000, 10_000, Number.NaN), true);
  });

  it("allTracksEnded", () => {
    assert.equal(allTracksEnded(null), true);
    assert.equal(allTracksEnded({ getTracks: () => [{ readyState: "ended" }] }), true);
    assert.equal(allTracksEnded({ getTracks: () => [{ readyState: "live" }] }), false);
    assert.equal(
      allTracksEnded({
        getTracks: () => {
          throw new Error("boom");
        },
      }),
      false,
    );
  });
});
