import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  acquireLiveVoiceOccupancy,
  getLiveVoiceOccupancyOwner,
  isLiveVoiceOccupied,
  releaseLiveVoiceOccupancy,
  setLiveVoiceOccupied,
  MAX_OCCUPANCY_OWNER_CHARS,
  subscribeLiveVoiceOccupied,
} from "./occupancy.ts";

describe("voice-live occupancy", () => {
  beforeEach(() => {
    setLiveVoiceOccupied(false);
  });

  it("isolates throwing subscribers and handles unsubscribe during emit safely", () => {
    const calls: string[] = [];
    let unsubSecond: (() => void) | null = null;

    const unsubFirst = subscribeLiveVoiceOccupied(() => {
      calls.push("first-throws");
      unsubSecond?.();
      throw new Error("listener boom");
    });
    unsubSecond = subscribeLiveVoiceOccupied(() => {
      calls.push("second");
    });
    const unsubThird = subscribeLiveVoiceOccupied(() => {
      calls.push("third");
    });

    assert.doesNotThrow(() => setLiveVoiceOccupied(true));
    assert.deepEqual(calls, ["first-throws", "second", "third"]);

    // Idempotent set does not re-emit
    setLiveVoiceOccupied(true);
    assert.equal(calls.length, 3);

    // Second was unsubscribed during the first emit; double-unsubscribe is a safe no-op
    unsubSecond();
    setLiveVoiceOccupied(false);
    assert.deepEqual(calls, ["first-throws", "second", "third", "first-throws", "third"]);

    unsubFirst();
    unsubThird();
  });

  it("enforces owner-scoped acquire/release and prevents stale owners from clobbering active sessions", () => {
    let emits = 0;
    const unsub = subscribeLiveVoiceOccupied(() => {
      emits += 1;
    });

    assert.equal(acquireLiveVoiceOccupancy("   "), false);
    assert.equal(isLiveVoiceOccupied(), false);

    assert.equal(acquireLiveVoiceOccupancy("session-1"), true);
    assert.equal(isLiveVoiceOccupied(), true);
    assert.equal(getLiveVoiceOccupancyOwner(), "session-1");
    assert.equal(emits, 1);

    // Re-acquiring by same owner is idempotent
    assert.equal(acquireLiveVoiceOccupancy("session-1"), true);
    assert.equal(emits, 1);

    // Competing owner is rejected
    assert.equal(acquireLiveVoiceOccupancy("session-2"), false);
    assert.equal(getLiveVoiceOccupancyOwner(), "session-1");

    // Wrong owner cannot release
    assert.equal(releaseLiveVoiceOccupancy("session-2"), false);
    assert.equal(isLiveVoiceOccupied(), true);

    // Correct owner releases
    assert.equal(releaseLiveVoiceOccupancy("session-1"), true);
    assert.equal(isLiveVoiceOccupied(), false);
    assert.equal(getLiveVoiceOccupancyOwner(), null);
    assert.equal(emits, 2);

    // Force-clear via setLiveVoiceOccupied(false) clears owner as well
    assert.equal(acquireLiveVoiceOccupancy("session-2"), true);
    setLiveVoiceOccupied(false);
    assert.equal(isLiveVoiceOccupied(), false);
    assert.equal(getLiveVoiceOccupancyOwner(), null);

    unsub();
  });

it("enforces strict boolean occupancy and rejects non-string owners (Cycle 673)", () => {
    setLiveVoiceOccupied(false);
    setLiveVoiceOccupied("yes" as unknown as boolean);
    assert.equal(isLiveVoiceOccupied(), false);
    assert.equal(acquireLiveVoiceOccupancy(null as unknown as string), false);
    assert.equal(acquireLiveVoiceOccupancy(123 as unknown as string), false);
    assert.equal(acquireLiveVoiceOccupancy("owner-a"), true);
    assert.equal(releaseLiveVoiceOccupancy(null as unknown as string), false);
    assert.equal(releaseLiveVoiceOccupancy({} as unknown as string), false);
    assert.equal(isLiveVoiceOccupied(), true);
    assert.equal(releaseLiveVoiceOccupancy("owner-a"), true);
    assert.equal(isLiveVoiceOccupied(), false);
  });

  it("keeps duplicate callback subscriptions independent and bounds oscillating re-entrant emits (Cycle 692)", () => {
    let calls = 0;
    const shared = () => {
      calls += 1;
    };
    const unsubA = subscribeLiveVoiceOccupied(shared);
    const unsubB = subscribeLiveVoiceOccupied(shared);

    setLiveVoiceOccupied(true);
    assert.equal(calls, 2);

    // Unsubscribing the first registration must not clobber the second
    unsubA();
    setLiveVoiceOccupied(false);
    assert.equal(calls, 3);
    unsubB();

    // Oscillating subscriber must not trigger RangeError stack overflow
    let toggles = 0;
    const unsubOsc = subscribeLiveVoiceOccupied(() => {
      toggles += 1;
      setLiveVoiceOccupied(!isLiveVoiceOccupied());
    });
    assert.doesNotThrow(() => setLiveVoiceOccupied(true));
    assert.ok(toggles >= 1 && toggles <= 16);
    unsubOsc();
    setLiveVoiceOccupied(false);
  });

  it("bounds maximum concurrent occupancy listeners to prevent unbounded leaks (Cycle 706)", () => {
    setLiveVoiceOccupied(false);
    const unsubs: Array<() => void> = [];
    let overflowCalls = 0;
    try {
      for (let i = 0; i < 1024; i += 1) {
        unsubs.push(subscribeLiveVoiceOccupied(() => {}));
      }
      const overflowUnsub = subscribeLiveVoiceOccupied(() => {
        overflowCalls += 1;
      });
      setLiveVoiceOccupied(true);
      assert.equal(overflowCalls, 0);
      overflowUnsub();
    } finally {
      for (const unsub of unsubs) unsub();
      setLiveVoiceOccupied(false);
    }
  });

  it("rejects oversized occupancy owner strings before trimming (Cycle 760)", () => {
    setLiveVoiceOccupied(false);
    const hugeOwner = "o".repeat(MAX_OCCUPANCY_OWNER_CHARS + 1);
    assert.equal(acquireLiveVoiceOccupancy(hugeOwner), false);
    assert.equal(isLiveVoiceOccupied(), false);
    assert.equal(acquireLiveVoiceOccupancy("voice-bar"), true);
    assert.equal(releaseLiveVoiceOccupancy(hugeOwner), false);
    assert.equal(isLiveVoiceOccupied(), true);
    assert.equal(releaseLiveVoiceOccupancy("voice-bar"), true);
    assert.equal(isLiveVoiceOccupied(), false);
  });
});
