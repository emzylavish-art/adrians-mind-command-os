import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  HOLD_TO_TALK_BLOCKED_ROLES,
  HOLD_TO_TALK_TAP_THRESHOLD_MS,
  createHoldToTalkController,
  heldLongEnough,
  isHoldToTalkBlockedTarget,
  isVoiceModalOpen,
  isHoldToTalkSpaceKey,
  shouldBeginHoldToTalk,
  shouldEndHoldToTalk,
  shouldToggleVoiceShortcut,
} from "./hold-to-talk.ts";

function el(partial: Record<string, unknown>): EventTarget {
  return partial as unknown as EventTarget;
}

describe("hold-to-talk Space", () => {
  it("ignores inputs, buttons, and auto-repeat", () => {
    assert.equal(isHoldToTalkBlockedTarget(el({ tagName: "INPUT" })), true);
    assert.equal(isHoldToTalkBlockedTarget(el({ tagName: "BUTTON" })), true);
    assert.equal(
      shouldBeginHoldToTalk({ key: " ", repeat: true, target: el({ tagName: "DIV" }) }),
      false,
    );
    assert.equal(
      shouldBeginHoldToTalk({ key: " ", repeat: false, target: el({ tagName: "DIV" }) }),
      true,
    );
    assert.equal(
      shouldBeginHoldToTalk({
        key: "v",
        shiftKey: true,
        ctrlKey: true,
        target: el({ tagName: "DIV" }),
      }),
      false,
    );
    assert.equal(shouldEndHoldToTalk({ key: " " }), true);
  });

  it("H14: blocks each ARIA interactive role that uses Space", () => {
    for (const role of HOLD_TO_TALK_BLOCKED_ROLES) {
      assert.equal(
        isHoldToTalkBlockedTarget(
          el({
            tagName: "DIV",
            getAttribute: (name: string) => (name === "role" ? role : null),
          }),
        ),
        true,
        `role=${role}`,
      );
      assert.equal(
        shouldBeginHoldToTalk({
          key: " ",
          target: el({
            tagName: "DIV",
            getAttribute: (name: string) => (name === "role" ? role : null),
          }),
        }),
        false,
        `begin role=${role}`,
      );
    }
  });

  it("H14: blocks contentEditable and closest() ancestors", () => {
    assert.equal(
      isHoldToTalkBlockedTarget(el({ tagName: "DIV", isContentEditable: true })),
      true,
    );
    assert.equal(
      isHoldToTalkBlockedTarget(
        el({
          tagName: "SPAN",
          closest: (sel: string) => (sel.includes("role='tab'") || sel.includes("[role='tab']") ? {} : null),
        }),
      ),
      true,
    );
    assert.equal(
      isHoldToTalkBlockedTarget(
        el({
          tagName: "SPAN",
          closest: (sel: string) => (sel.includes("aria-modal") ? {} : null),
        }),
      ),
      true,
    );
  });

  it("H14: blocks Space and Ctrl+Shift+V while a modal/dialog is open", () => {
    const openModalDoc = {
      querySelector: (sel: string) => (sel.includes("aria-modal") || sel.includes("dialog") ? {} : null),
    };
    const closedDoc = { querySelector: () => null };
    assert.equal(isVoiceModalOpen(openModalDoc), true);
    assert.equal(isVoiceModalOpen(closedDoc), false);
    assert.equal(
      shouldBeginHoldToTalk({ key: " ", target: el({ tagName: "DIV" }) }, openModalDoc),
      false,
    );
    assert.equal(
      shouldBeginHoldToTalk({ key: " ", target: el({ tagName: "DIV" }) }, closedDoc),
      true,
    );
    assert.equal(
      shouldToggleVoiceShortcut(
        { key: "v", shiftKey: true, ctrlKey: true, metaKey: false, target: el({ tagName: "DIV" }) },
        openModalDoc,
      ),
      false,
    );
    assert.equal(
      shouldToggleVoiceShortcut(
        { key: "v", shiftKey: true, ctrlKey: true, metaKey: false, target: el({ tagName: "DIV" }) },
        closedDoc,
      ),
      true,
    );
  });

  it("uses tap threshold and stops on blur", () => {
    assert.equal(heldLongEnough(0, HOLD_TO_TALK_TAP_THRESHOLD_MS - 1), false);
    assert.equal(heldLongEnough(0, HOLD_TO_TALK_TAP_THRESHOLD_MS), true);
  });

  it("controller starts after threshold, cancels on release even before listening, stops on blur", async () => {
    let listening = false;
    const log: string[] = [];
    const ctl = createHoldToTalkController({
      start: () => {
        listening = true;
        log.push("start");
      },
      stop: () => {
        listening = false;
        log.push("stop");
      },
      isListening: () => listening,
      thresholdMs: 30,
      getDocument: () => ({ querySelector: () => null }),
    });
    const target = el({ tagName: "DIV" });
    ctl.onKeyDown({ key: " ", repeat: false, target, preventDefault() {} } as unknown as KeyboardEvent);
    await new Promise((r) => setTimeout(r, 120));
    assert.deepEqual(log, ["start"]);
    // Release always stops after a real hold (cancels in-flight mint path).
    ctl.onKeyUp({ key: " ", preventDefault() {} } as unknown as KeyboardEvent);
    assert.deepEqual(log, ["start", "stop"]);

    log.length = 0;
    listening = false;
    ctl.onKeyDown({ key: " ", repeat: false, target, preventDefault() {} } as unknown as KeyboardEvent);
    await new Promise((r) => setTimeout(r, 120));
    ctl.onBlurOrHide();
    assert.deepEqual(log, ["start", "stop"]);
  });

  it("heldLongEnough rejects non-finite timestamps/thresholds", () => {
    assert.equal(heldLongEnough(Number.NaN, 500), false);
    assert.equal(heldLongEnough(0, Number.POSITIVE_INFINITY), false);
    assert.equal(heldLongEnough(0, 500, Number.NaN), false);
  });

  it("dispose() ignores subsequent keydown events", async () => {
    const log: string[] = [];
    const ctl = createHoldToTalkController({
      start: () => log.push("start"),
      stop: () => log.push("stop"),
      isListening: () => false,
      thresholdMs: 20,
      getDocument: () => ({ querySelector: () => null }),
    });
    ctl.dispose();
    const target = el({ tagName: "DIV" });
    ctl.onKeyDown({ key: " ", repeat: false, target, preventDefault() {} } as unknown as KeyboardEvent);
    await new Promise((r) => setTimeout(r, 60));
    assert.deepEqual(log, []);
    assert.equal(ctl.isHolding(), false);
  });

  it("reschedules when threshold timer fires 1ms early instead of wedging hold state", async () => {
    let clock = 1000;
    let calls = 0;
    const log: string[] = [];
    const ctl = createHoldToTalkController({
      start: () => log.push("start"),
      stop: () => log.push("stop"),
      isListening: () => false,
      thresholdMs: 20,
      now: () => {
        calls++;
        // Call 1 (onKeyDown): 1000; Call 2 (first timer check): 1019 (1ms early); Call 3 (retry): 1025
        if (calls === 1) return clock;
        if (calls === 2) return clock + 19;
        return clock + 25;
      },
      getDocument: () => ({ querySelector: () => null }),
    });
    const target = el({ tagName: "DIV" });
    ctl.onKeyDown({ key: " ", repeat: false, target, preventDefault() {} } as unknown as KeyboardEvent);
    await new Promise((r) => setTimeout(r, 80));
    assert.deepEqual(log, ["start"]);
    assert.equal(ctl.isHolding(), true);
    ctl.onKeyUp({ key: " ", preventDefault() {} } as unknown as KeyboardEvent);
    assert.deepEqual(log, ["start", "stop"]);
  });

  it("guards frozen roles, hostile target getters, composing events, missing preventDefault, and throwing start()", async () => {
    assert.equal(Object.isFrozen(HOLD_TO_TALK_BLOCKED_ROLES), true);
    const hostileTarget = {
      get tagName(): string { throw new Error("boom"); },
      get isContentEditable(): boolean { throw new Error("boom"); },
      getAttribute() { throw new Error("boom"); },
      closest() { throw new Error("boom"); },
    } as unknown as EventTarget;
    assert.equal(isHoldToTalkBlockedTarget(hostileTarget), false);
    assert.equal(shouldBeginHoldToTalk(null as unknown as { key: string }), false);
    assert.equal(shouldEndHoldToTalk(null as unknown as { key: string }), false);
    assert.equal(shouldToggleVoiceShortcut(null as unknown as { key: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }), false);
    assert.equal(shouldBeginHoldToTalk({ key: " ", isComposing: true }, { querySelector: () => null }), false);

    // Missing preventDefault + throwing start() must not wedge isHolding()
    let stopCalls = 0;
    const ctl = createHoldToTalkController({
      start: () => { throw new Error("mic failed"); },
      stop: () => { stopCalls++; },
      isListening: () => false,
      thresholdMs: 5,
      getDocument: () => ({ querySelector: () => null }),
    });
    ctl.onKeyDown({ key: " ", repeat: false, target: el({ tagName: "DIV" }) } as unknown as KeyboardEvent);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(ctl.isHolding(), false);
    ctl.onKeyUp({ key: " " } as unknown as KeyboardEvent);
    assert.equal(stopCalls, 0);
    ctl.dispose();

    // shouldToggleVoiceShortcut rejects auto-repeat and IME composition
    assert.equal(
      shouldToggleVoiceShortcut(
        { key: "V", shiftKey: true, ctrlKey: true, metaKey: false, repeat: true },
        { querySelector: () => null },
      ),
      false,
    );
    assert.equal(
      shouldToggleVoiceShortcut(
        { key: "V", shiftKey: true, ctrlKey: true, metaKey: false, isComposing: true },
        { querySelector: () => null },
      ),
      false,
    );

    // Throwing isListening() inside threshold callback must not wedge isHolding()
    let stopCalls2 = 0;
    const ctl2 = createHoldToTalkController({
      start: () => {},
      stop: () => { stopCalls2++; },
      isListening: () => { throw new Error("state boom"); },
      thresholdMs: 5,
      getDocument: () => ({ querySelector: () => null }),
    });
    ctl2.onKeyDown({ key: " ", repeat: false, target: el({ tagName: "DIV" }) } as unknown as KeyboardEvent);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(ctl2.isHolding(), false);
    ctl2.onKeyUp({ key: " " } as unknown as KeyboardEvent);
    assert.equal(stopCalls2, 0);
    ctl2.dispose();
  });

  it("does not hijack or stop a pre-existing listening session when Space is held and released", async () => {
    const log: string[] = [];
    const ctl = createHoldToTalkController({
      start: () => log.push("start"),
      stop: () => log.push("stop"),
      isListening: () => true,
      thresholdMs: 20,
      getDocument: () => ({ querySelector: () => null }),
    });
    const target = el({ tagName: "DIV" });
    ctl.onKeyDown({ key: " ", repeat: false, target, preventDefault() {} } as unknown as KeyboardEvent);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(ctl.isHolding(), false);
    ctl.onKeyUp({ key: " ", preventDefault() {} } as unknown as KeyboardEvent);
    ctl.onBlurOrHide();
    assert.deepEqual(log, []);
  });

  it("recovers from throwing now()/getDocument() in timer and isolates throwing stop()/preventDefault() (Cycle 664)", async () => {
    let clockThrows = false;
    let t = 1000;
    let startCalls = 0;
    const ctl = createHoldToTalkController({
      start: () => { startCalls++; },
      stop: () => { throw new Error("stop teardown boom"); },
      isListening: () => false,
      now: () => {
        if (clockThrows) throw new Error("clock boom");
        return t;
      },
      thresholdMs: 15,
      getDocument: () => ({ querySelector: () => null }),
    });
    const target = el({ tagName: "DIV" });
    const badPrevent = () => { throw new Error("preventDefault boom"); };

    // First hold: clock throws when timer fires; controller must disarm rather than wedge permanently
    ctl.onKeyDown({ key: " ", repeat: false, target, preventDefault: badPrevent } as unknown as KeyboardEvent);
    clockThrows = true;
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(ctl.isHolding(), false);
    assert.equal(startCalls, 0);

    // Second hold: clock recovers; controller must accept a fresh Space hold and isolate throwing stop()
    clockThrows = false;
    t = 2000;
    ctl.onKeyDown({ key: " ", repeat: false, target, preventDefault: badPrevent } as unknown as KeyboardEvent);
    t = 2050;
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(ctl.isHolding(), true);
    assert.equal(startCalls, 1);

    assert.doesNotThrow(() => {
      ctl.onKeyUp({ key: " ", preventDefault: badPrevent } as unknown as KeyboardEvent);
    });
    assert.equal(ctl.isHolding(), false);

    // Also verify throwing stop() on dispose() is isolated
    t = 3000;
    ctl.onKeyDown({ key: " ", repeat: false, target, preventDefault: badPrevent } as unknown as KeyboardEvent);
    t = 3050;
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(ctl.isHolding(), true);
    assert.doesNotThrow(() => ctl.dispose());
    assert.equal(ctl.isHolding(), false);
  });

  it("guards hostile event/DOM getters, re-entrant isListening() cancellation, and backward clock jumps (Cycle 696)", async () => {
    const hostileEvent = {} as KeyboardEvent;
    Object.defineProperty(hostileEvent, "isComposing", {
      get() {
        throw new Error("hostile isComposing");
      },
    });
    assert.equal(shouldBeginHoldToTalk(hostileEvent), false);
    assert.equal(shouldToggleVoiceShortcut(hostileEvent as unknown as Parameters<typeof shouldToggleVoiceShortcut>[0]), false);

    const hostileDoc = {};
    Object.defineProperty(hostileDoc, "querySelector", {
      get() {
        throw new Error("hostile querySelector");
      },
    });
    assert.equal(isVoiceModalOpen(hostileDoc as unknown as Document), false);

    const hostileTarget = {};
    Object.defineProperty(hostileTarget, "closest", {
      get() {
        throw new Error("hostile closest");
      },
    });
    Object.defineProperty(hostileTarget, "getAttribute", {
      get() {
        throw new Error("hostile getAttribute");
      },
    });
    assert.equal(isHoldToTalkBlockedTarget(hostileTarget as unknown as EventTarget), false);

    // Re-entrant release inside isListening() must not call start()
    let started = 0;
    let t = 1000;
    const ctl = createHoldToTalkController({
      start: () => {
        started += 1;
      },
      stop: () => {},
      isListening: () => {
        ctl.onBlurOrHide();
        return false;
      },
      now: () => t,
      thresholdMs: 20,
      getDocument: () => null,
    });
    const target = { tagName: "DIV", getAttribute: () => null, closest: () => null } as unknown as EventTarget;
    ctl.onKeyDown({ key: " ", repeat: false, target } as unknown as KeyboardEvent);
    t = 1030;
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(started, 0);
    assert.equal(ctl.isHolding(), false);
    ctl.dispose();

    // Backward clock jump clamps retry delay instead of scheduling a massive timeout
    let jumpStarts = 0;
    let clockCalls = 0;
    const jumpCtl = createHoldToTalkController({
      start: () => {
        jumpStarts += 1;
      },
      stop: () => {},
      isListening: () => false,
      now: () => {
        clockCalls += 1;
        if (clockCalls === 1) return 5000;
        if (clockCalls === 2) return 1000; // -4000ms backward NTP jump
        return 5050;
      },
      thresholdMs: 20,
      getDocument: () => null,
    });
    jumpCtl.onKeyDown({ key: " ", repeat: false, target } as unknown as KeyboardEvent);
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(jumpStarts, 1);
    assert.equal(jumpCtl.isHolding(), true);
    jumpCtl.dispose();
  });


  it("single-reads event/DOM getters, handles multi-token ARIA roles, freezes controller, and prevents re-entrant preventDefault timer leaks (Cycle 751)", async () => {
    // Single-read event.key / event.code in shouldBeginHoldToTalk
    let keyReads = 0;
    let codeReads = 0;
    const singleReadEvent = {
      get key() {
        keyReads += 1;
        return keyReads === 1 ? " " : "x";
      },
      get code() {
        codeReads += 1;
        return codeReads === 1 ? "Space" : "KeyX";
      },
      repeat: false,
      target: { tagName: "DIV", getAttribute: () => null, closest: () => null } as unknown as EventTarget,
    };
    assert.equal(shouldBeginHoldToTalk(singleReadEvent, null), true);
    assert.equal(keyReads, 1);
    assert.equal(codeReads, 1);

    // Multi-token ARIA role and modal role without closest()
    assert.equal(
      isHoldToTalkBlockedTarget({
        tagName: "DIV",
        getAttribute: (name: string) => (name === "role" ? "presentation button" : null),
      } as unknown as EventTarget),
      true,
    );
    assert.equal(
      isHoldToTalkBlockedTarget({
        tagName: "DIV",
        getAttribute: (name: string) => (name === "role" ? "dialog" : null),
      } as unknown as EventTarget),
      true,
    );

    // Single-read getAttribute / closest / querySelector
    let getAttrReads = 0;
    let closestReads = 0;
    const domTarget = {
      tagName: "DIV",
      get getAttribute() {
        getAttrReads += 1;
        return (name: string) => (name === "role" ? "presentation" : null);
      },
      get closest() {
        closestReads += 1;
        return () => null;
      },
    } as unknown as EventTarget;
    assert.equal(isHoldToTalkBlockedTarget(domTarget), false);
    assert.equal(getAttrReads, 1);
    assert.equal(closestReads, 2); // 1 in isEditableKeyboardTarget + 1 single-read in isHoldToTalkBlockedTarget

    let qsReads = 0;
    const singleQsDoc = {
      get querySelector() {
        qsReads += 1;
        return () => null;
      },
    };
    assert.equal(isVoiceModalOpen(singleQsDoc), false);
    assert.equal(qsReads, 1);

    // Re-entrant dispose() inside event.preventDefault() must not schedule a timer or call start()
    let starts = 0;
    let t = 1000;
    const ctl = createHoldToTalkController({
      start: () => {
        starts += 1;
      },
      stop: () => {},
      isListening: () => false,
      now: () => t,
      thresholdMs: 20,
      getDocument: () => null,
    });
    assert.equal(Object.isFrozen(ctl), true);

    ctl.onKeyDown({
      key: " ",
      code: "Space",
      repeat: false,
      target: { tagName: "DIV", getAttribute: () => null, closest: () => null } as unknown as EventTarget,
      preventDefault() {
        ctl.dispose();
      },
    } as unknown as KeyboardEvent);
    t = 1050;
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(starts, 0);
    assert.equal(ctl.isHolding(), false);
  });

  it("guards hostile global document getter and array inputs (cycle 767)", () => {
    const origDocDesc = Object.getOwnPropertyDescriptor(globalThis, "document");
    try {
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        get() {
          throw new Error("hostile document");
        },
      });
      assert.equal(isVoiceModalOpen(), false);

      const arrDoc = Object.assign([], { querySelector: () => ({}) });
      assert.equal(isVoiceModalOpen(arrDoc as unknown as Parameters<typeof isVoiceModalOpen>[0]), false);

      const arrEvent = Object.assign([], { key: " ", code: "Space", shiftKey: true, ctrlKey: true, metaKey: false });
      assert.equal(isHoldToTalkSpaceKey(arrEvent as unknown as Parameters<typeof isHoldToTalkSpaceKey>[0]), false);
      assert.equal(shouldBeginHoldToTalk(arrEvent as unknown as Parameters<typeof shouldBeginHoldToTalk>[0], null), false);
      assert.equal(shouldToggleVoiceShortcut(arrEvent as unknown as Parameters<typeof shouldToggleVoiceShortcut>[0], null), false);

      const arrInput = Object.assign([], { start: () => {}, stop: () => {}, isListening: () => false });
      const ctl = createHoldToTalkController(arrInput as unknown as Parameters<typeof createHoldToTalkController>[0]);
      assert.equal(ctl.isHolding(), false);
      ctl.dispose();
    } finally {
      if (origDocDesc) Object.defineProperty(globalThis, "document", origDocDesc);
      else delete (globalThis as Record<string, unknown>).document;
    }
  });
});
