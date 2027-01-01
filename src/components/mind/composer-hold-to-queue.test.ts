import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CLICK_SUPPRESS_TTL_MS,
  createHoldToQueueController,
  HOLD_CANCEL_MOVE_PX,
  HOLD_TO_QUEUE_MS,
  isQueueChordKey,
  type HoldToQueuePhase,
} from "./composer-hold-to-queue.ts";

function fakeTimers() {
  let nextId = 1;
  const tasks = new Map<number, { fn: () => void; ms: number }>();
  return {
    setTimer(fn: () => void, ms: number) {
      const id = nextId++;
      tasks.set(id, { fn, ms });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer(id: ReturnType<typeof setTimeout>) {
      tasks.delete(id as unknown as number);
    },
    flushAll() {
      const items = [...tasks.entries()];
      tasks.clear();
      for (const [, task] of items) task.fn();
    },
    flushByMs(ms: number) {
      const items = [...tasks.entries()].filter(([, task]) => task.ms === ms);
      for (const [id, task] of items) {
        tasks.delete(id);
        task.fn();
      }
    },
    get pendingCount() {
      return tasks.size;
    },
    countByMs(ms: number) {
      return [...tasks.values()].filter((task) => task.ms === ms).length;
    },
  };
}

describe("Hold-to-Queue Send controller", () => {
  it("short tap (<380ms) does not queue and does not suppress click", () => {
    const timers = fakeTimers();
    let commits = 0;
    const phases: HoldToQueuePhase[] = [];
    const ctrl = createHoldToQueueController({
      isEnabled: () => true,
      onCommit: () => { commits += 1; },
      onPhaseChange: (p) => phases.push(p),
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });
    ctrl.pointerDown({ pointerId: 1, button: 0, clientX: 10, clientY: 10 });
    assert.equal(ctrl.getPhase(), "arming");
    assert.equal(timers.pendingCount, 1);
    ctrl.pointerUp({ pointerId: 1 });
    assert.equal(timers.pendingCount, 0);
    assert.equal(commits, 0);
    assert.equal(ctrl.consumeClickSuppression(), false);
    assert.deepEqual(phases, ["arming", "idle"]);
  });

  it("hold (>=380ms) queues once, vibrates, and suppresses synthesized click", () => {
    const timers = fakeTimers();
    let commits = 0;
    let vibes = 0;
    const ctrl = createHoldToQueueController({
      holdMs: HOLD_TO_QUEUE_MS,
      isEnabled: () => true,
      onCommit: () => { commits += 1; },
      vibrate: () => { vibes += 1; },
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });
    ctrl.pointerDown({ pointerId: 7, button: 0, clientX: 20, clientY: 20 });
    timers.flushAll();
    assert.equal(commits, 1);
    assert.equal(vibes, 1);
    assert.equal(ctrl.getPhase(), "committed");
    ctrl.pointerUp({ pointerId: 7 });
    assert.equal(ctrl.consumeClickSuppression(), true);
    assert.equal(ctrl.consumeClickSuppression(), false);
  });

  it("drag-out beyond cancel threshold cancels arming and suppresses click", () => {
    const timers = fakeTimers();
    let commits = 0;
    const ctrl = createHoldToQueueController({
      cancelMovePx: HOLD_CANCEL_MOVE_PX,
      isEnabled: () => true,
      onCommit: () => { commits += 1; },
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });
    ctrl.pointerDown({ pointerId: 2, button: 0, clientX: 10, clientY: 10 });
    ctrl.pointerMove({ pointerId: 2, clientX: 10 + HOLD_CANCEL_MOVE_PX + 2, clientY: 10 });
    assert.equal(timers.countByMs(HOLD_TO_QUEUE_MS), 0);
    assert.equal(timers.countByMs(CLICK_SUPPRESS_TTL_MS), 1);
    assert.equal(ctrl.getPhase(), "idle");
    timers.flushByMs(HOLD_TO_QUEUE_MS);
    assert.equal(commits, 0);
    assert.equal(ctrl.consumeClickSuppression(), true);
    assert.equal(timers.pendingCount, 0);
  });

  it("pointercancel cancels cleanly without queuing", () => {
    const timers = fakeTimers();
    let commits = 0;
    const ctrl = createHoldToQueueController({
      isEnabled: () => true,
      onCommit: () => { commits += 1; },
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });
    ctrl.pointerDown({ pointerId: 3, button: 0, clientX: 0, clientY: 0 });
    ctrl.pointerCancel({ pointerId: 3 });
    assert.equal(timers.countByMs(HOLD_TO_QUEUE_MS), 0);
    assert.equal(timers.countByMs(CLICK_SUPPRESS_TTL_MS), 1);
    assert.equal(commits, 0);
    assert.equal(ctrl.consumeClickSuppression(), true);
    assert.equal(timers.pendingCount, 0);
  });

  it("disabled/Stop state never arms or suppresses click", () => {
    const timers = fakeTimers();
    let commits = 0;
    const ctrl = createHoldToQueueController({
      isEnabled: () => false,
      onCommit: () => { commits += 1; },
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });
    ctrl.pointerDown({ pointerId: 4, button: 0, clientX: 0, clientY: 0 });
    assert.equal(ctrl.getPhase(), "idle");
    assert.equal(timers.pendingCount, 0);
    ctrl.pointerUp({ pointerId: 4 });
    assert.equal(ctrl.consumeClickSuppression(), false);
    assert.equal(commits, 0);
  });

  it("Alt+Enter chord matches only clean non-composing Alt+Enter", () => {
    assert.equal(isQueueChordKey({ key: "Enter", altKey: true, ctrlKey: false, metaKey: false, shiftKey: false }), true);
    assert.equal(isQueueChordKey({ key: "Enter", altKey: false, ctrlKey: false, metaKey: false, shiftKey: false }), false);
    assert.equal(isQueueChordKey({ key: "Enter", altKey: true, ctrlKey: false, metaKey: false, shiftKey: true }), false);
    assert.equal(isQueueChordKey({ key: "Enter", altKey: true, ctrlKey: true, metaKey: false, shiftKey: false }), false);
    assert.equal(isQueueChordKey({ key: "Enter", altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: true }), false);
    assert.equal(isQueueChordKey({ key: "Enter", altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, keyCode: 229 }), false);
  });

  it("cancelArming after onCommit preserves click suppression and committed pulse", () => {
    const timers = fakeTimers();
    let canHold = true;
    let commits = 0;
    const ctrl = createHoldToQueueController({
      isEnabled: () => canHold,
      onCommit: () => {
        commits += 1;
        // Simulate draft clearing immediately disabling Hold-to-Queue.
        canHold = false;
        ctrl.cancelArming();
      },
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });
    ctrl.pointerDown({ pointerId: 9, button: 0, clientX: 5, clientY: 5 });
    timers.flushAll();
    assert.equal(commits, 1);
    assert.equal(ctrl.getPhase(), "committed");
    ctrl.pointerUp({ pointerId: 9 });
    assert.equal(ctrl.getPhase(), "committed");
    assert.equal(ctrl.consumeClickSuppression(), true);
    timers.flushAll();
    assert.equal(ctrl.getPhase(), "idle");
  });

  it("click suppression expires if no synthesized click arrives after pointerUp", () => {
    const timers = fakeTimers();
    const ctrl = createHoldToQueueController({
      isEnabled: () => true,
      onCommit: () => undefined,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });
    ctrl.pointerDown({ pointerId: 11, button: 0, clientX: 0, clientY: 0 });
    timers.flushAll(); // commits + starts pulse timer
    ctrl.pointerUp({ pointerId: 11 }); // starts suppression TTL timer
    timers.flushAll(); // pulse completes AND suppression expires
    assert.equal(ctrl.getPhase(), "idle");
    assert.equal(ctrl.consumeClickSuppression(), false);
  });
});
