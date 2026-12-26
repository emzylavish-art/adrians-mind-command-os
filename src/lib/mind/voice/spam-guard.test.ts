import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CANCEL_BUDGET_MAX,
  MAX_MEDIA_TRACKS,
  MAX_SPAM_GUARD_TEXT_CHARS,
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
  it("guards non-string payloads, nullish state objects, and MAX_SAFE_INTEGER flight generations", () => {
    const d = createTranscriptDedupe();
    assert.equal(shouldAcceptTranscript(d, null as never, 1000), false);
    assert.equal(shouldAcceptTranscript(d, 123 as never, 1000), false);
    assert.equal(shouldAcceptTranscript(null as never, "hi", 1000), false);

    const q = createSpeakQueue();
    assert.equal(enqueueSpeak(q, null as never), "ignore");
    assert.equal(enqueueSpeak(q, undefined as never), "ignore");
    assert.equal(enqueueSpeak(null as never, "hi"), "ignore");
    q.pending = "   ";
    assert.equal(completeSpeak(q), null);
    assert.equal(completeSpeak(null as never), null);

    const gate = createFlightGate();
    gate.generation = Number.MAX_SAFE_INTEGER;
    const f = beginFlight(gate);
    assert.deepEqual(f, { generation: 1 });
    assert.equal(isCurrentFlight(gate, 1), true);
    endFlight(gate, 1);
    assert.equal(gate.inflight, false);

    assert.equal(allowCancel(null as never, 1000), false);
    assert.deepEqual(nextMuteState(undefined as never, 0 as never), { changed: false, muted: false });
    assert.equal(allTracksEnded({} as never), false);
  });

  it("guards arrays, fractional flight/cancel counts, whitespace-corrupted queue active, and hostile stream getters (cycle 671)", () => {
    assert.equal(beginFlight([] as unknown as ReturnType<typeof createFlightGate>), null);
    const g = createFlightGate();
    const f = beginFlight(g)!;
    assert.equal(isCurrentFlight(g, 1.5), false);
    endFlight(g, 1.5);
    assert.equal(g.inflight, true);
    endFlight(g, f.generation);
    assert.equal(g.inflight, false);

    const b = createCancelBudget(1000);
    b.count = 3.5;
    assert.equal(allowCancel(b, 1001), true);
    assert.equal(b.count, 1);

    const q = createSpeakQueue();
    q.active = "   ";
    assert.equal(enqueueSpeak(q, "hello"), "start");
    assert.equal(q.active, "hello");

    const hostileStream = Object.defineProperty({}, "getTracks", {
      get() {
        throw new Error("denied");
      },
    });
    assert.equal(allTracksEnded(hostileStream as unknown as Parameters<typeof allTracksEnded>[0]), false);
  });

  it("guards single-read flipping getters on flight/cancel/dedupe/tracks and freezes result objects (cycle 702)", () => {
    // Flipping generation getter on FlightGate must be read once
    let genReads = 0;
    let storedGen = 4;
    const gate = {
      inflight: false,
      get generation(): number {
        genReads += 1;
        return genReads === 1 ? storedGen : Number.NaN;
      },
      set generation(v: number) {
        storedGen = v;
      },
    };
    const flight = beginFlight(gate);
    assert.equal(genReads, 1);
    assert.deepEqual(flight, { generation: 5 });
    assert.equal(Object.isFrozen(flight), true);
    assert.equal(storedGen, 5);

    // Flipping windowStartMs/count getters on CancelBudget must be read once each
    let startReads = 0;
    let countReads = 0;
    let storedStart = 1000;
    let storedCount = 1;
    const budget = {
      get windowStartMs(): number {
        startReads += 1;
        return startReads === 1 ? storedStart : Number.NaN;
      },
      set windowStartMs(v: number) {
        storedStart = v;
      },
      get count(): number {
        countReads += 1;
        return countReads === 1 ? storedCount : 999;
      },
      set count(v: number) {
        storedCount = v;
      },
    };
    assert.equal(allowCancel(budget, 1500), true);
    assert.equal(startReads, 1);
    assert.equal(countReads, 1);
    assert.equal(storedCount, 2);

    // Flipping atMs getter on TranscriptDedupe must be read once
    let atMsReads = 0;
    let storedAt = 1000;
    const dedupe = {
      last: "hello",
      get atMs(): number {
        atMsReads += 1;
        return atMsReads === 1 ? storedAt : Number.NaN;
      },
      set atMs(v: number) {
        storedAt = v;
      },
    };
    assert.equal(shouldAcceptTranscript(dedupe, "hello", 1500, 2000), false);
    assert.equal(atMsReads, 1);

    // Flipping getTracks getter on stream must be read once
    let getTracksReads = 0;
    const flippingStream = {
      get getTracks() {
        getTracksReads += 1;
        if (getTracksReads === 1) return () => [{ readyState: "ended" }];
        throw new Error("second read boom");
      },
    };
    assert.equal(allTracksEnded(flippingStream), true);
    assert.equal(getTracksReads, 1);

    // nextMuteState returns frozen objects
    assert.equal(Object.isFrozen(nextMuteState(false, true)), true);
    assert.equal(Object.isFrozen(nextMuteState(true, true)), true);
  });
  it("bounds transcript/speak text, rejects sparse or oversized track arrays, and guards frozen/hostile state objects (cycle 753)", () => {
    const huge = "a".repeat(MAX_SPAM_GUARD_TEXT_CHARS - 1) + "😀" + "z".repeat(500);
    const dedupe = createTranscriptDedupe();
    assert.equal(shouldAcceptTranscript(dedupe, huge, 1000), true);
    assert.ok(dedupe.last.length <= MAX_SPAM_GUARD_TEXT_CHARS);
    assert.equal(dedupe.last.endsWith("\uD83D"), false);
    assert.equal(shouldAcceptTranscript(dedupe, huge, 1500), false);

    const queue = createSpeakQueue();
    assert.equal(enqueueSpeak(queue, huge), "start");
    assert.ok((queue.active ?? "").length <= MAX_SPAM_GUARD_TEXT_CHARS);
    assert.equal((queue.active ?? "").endsWith("\uD83D"), false);
    queue.pending = huge;
    const next = completeSpeak(queue);
    assert.ok(next && next.length <= MAX_SPAM_GUARD_TEXT_CHARS);
    assert.equal(next.endsWith("\uD83D"), false);

    // Sparse array holes and oversized track arrays must not pass allTracksEnded
    const sparse = new Array(3) as { readyState: string }[];
    assert.equal(allTracksEnded({ getTracks: () => sparse }), false);
    const tooMany = Array.from({ length: MAX_MEDIA_TRACKS + 1 }, () => ({ readyState: "ended" }));
    assert.equal(allTracksEnded({ getTracks: () => tooMany }), false);

    // Frozen/hostile state objects must not throw uncaught TypeErrors
    const frozenGate = Object.freeze(createFlightGate());
    assert.equal(beginFlight(frozenGate), null);
    assert.doesNotThrow(() => endFlight(frozenGate, 1));
    assert.equal(isCurrentFlight(frozenGate, 1), false);
    const frozenBudget = Object.freeze(createCancelBudget(1000));
    assert.equal(allowCancel(frozenBudget, 1000), false);
    const frozenDedupe = Object.freeze(createTranscriptDedupe());
    assert.equal(shouldAcceptTranscript(frozenDedupe, "hi", 1000), false);
    const frozenQueue = Object.freeze(createSpeakQueue());
    assert.equal(enqueueSpeak(frozenQueue, "hi"), "ignore");
    assert.equal(completeSpeak(frozenQueue), null);
  });
});
