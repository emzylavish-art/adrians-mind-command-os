import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { barRootStyle, clampLiveLevel, muteButtonAria, shouldEndLiveSessionOnEscape } from "./bar-state.ts";
import { phaseToUiAttr } from "./types.ts";

describe("live-voice bar state mapping", () => {
  it("maps session phases onto data-live-voice values", () => {
    assert.equal(phaseToUiAttr("off", false), "off");
    assert.equal(phaseToUiAttr("connecting", false), "connecting");
    assert.equal(phaseToUiAttr("listening", false), "listening");
    assert.equal(phaseToUiAttr("user_speaking", false), "user-speaking");
    assert.equal(phaseToUiAttr("assistant_speaking", false), "assistant-speaking");
    assert.equal(phaseToUiAttr("interrupted", false), "interrupted");
    assert.equal(phaseToUiAttr("listening", true), "muted");
    assert.equal(phaseToUiAttr("error", false), "error");
  });

  it("clamps --live-level and mute aria labels", () => {
    assert.equal(clampLiveLevel(undefined), 0);
    assert.equal(clampLiveLevel(1.7), 1);
    assert.equal(clampLiveLevel(-2), 0);
    assert.equal(clampLiveLevel(0.456), 0.46);
    assert.deepEqual(muteButtonAria(false, false), { label: "Start live voice", pressed: false });
    assert.deepEqual(muteButtonAria(true, false), { label: "Mute", pressed: false });
    assert.deepEqual(muteButtonAria(true, true), { label: "Unmute", pressed: true });
    assert.equal(barRootStyle(0.5)["--live-level"], "0.5");
  });

  it("clamps non-finite levels (NaN, +/-Infinity, null) safely to 0", () => {
    assert.equal(clampLiveLevel(Number.NaN), 0);
    assert.equal(clampLiveLevel(Number.POSITIVE_INFINITY), 0);
    assert.equal(clampLiveLevel(Number.NEGATIVE_INFINITY), 0);
    assert.equal(clampLiveLevel(null), 0);
    assert.equal(barRootStyle(Number.POSITIVE_INFINITY)["--live-level"], "0");
    assert.equal(barRootStyle(undefined)["--live-level"], "0");
  });

  it("shouldEndLiveSessionOnEscape yields to any open modal dialog even when focus is outside it", () => {
    assert.equal(
      shouldEndLiveSessionOnEscape({
        key: "Escape",
        sessionActive: true,
        targetInsideDialog: false,
        hasOpenModalDialog: false,
      }),
      true,
    );
    assert.equal(
      shouldEndLiveSessionOnEscape({
        key: "Escape",
        sessionActive: true,
        targetInsideDialog: false,
        hasOpenModalDialog: true,
      }),
      false,
    );
    assert.equal(
      shouldEndLiveSessionOnEscape({
        key: "Escape",
        sessionActive: true,
        targetInsideDialog: true,
        hasOpenModalDialog: false,
      }),
      false,
    );
    assert.equal(
      shouldEndLiveSessionOnEscape({
        key: "Escape",
        sessionActive: false,
        targetInsideDialog: false,
        hasOpenModalDialog: false,
      }),
      false,
    );
    assert.equal(
      shouldEndLiveSessionOnEscape({
        key: "Enter",
        sessionActive: true,
        targetInsideDialog: false,
        hasOpenModalDialog: false,
      }),
      false,
    );
  });

  it("hardens clampLiveLevel, muteButtonAria, and shouldEndLiveSessionOnEscape against non-booleans, -0, and hostile getters (Cycle 672)", () => {
    assert.equal(Object.is(clampLiveLevel(-0.001), 0), true);
    assert.deepEqual(muteButtonAria("true" as unknown as boolean, true), {
      label: "Start live voice",
      pressed: false,
    });
    assert.deepEqual(muteButtonAria(true, "yes" as unknown as boolean), {
      label: "Mute",
      pressed: false,
    });

    assert.equal(shouldEndLiveSessionOnEscape(null as unknown as Parameters<typeof shouldEndLiveSessionOnEscape>[0]), false);
    assert.equal(
      shouldEndLiveSessionOnEscape({
        key: "Escape",
        sessionActive: "true" as unknown as boolean,
        targetInsideDialog: false,
        hasOpenModalDialog: false,
      }),
      false,
    );
    const hostileOptions = Object.defineProperty({}, "key", {
      get() {
        throw new Error("hostile getter");
      },
    }) as Parameters<typeof shouldEndLiveSessionOnEscape>[0];
    assert.equal(shouldEndLiveSessionOnEscape(hostileOptions), false);
  });

  it("freezes muteButtonAria/barRootStyle snapshots and single-reads shouldEndLiveSessionOnEscape options (Cycle 706)", () => {
    const aria = muteButtonAria(true, true);
    assert.equal(Object.isFrozen(aria), true);
    const style = barRootStyle(0.5);
    assert.equal(Object.isFrozen(style), true);

    let keyReads = 0;
    const flipping = {
      get key() {
        keyReads += 1;
        return keyReads === 1 ? "Escape" : "Enter";
      },
      sessionActive: true,
      targetInsideDialog: false,
      hasOpenModalDialog: false,
    };
    assert.equal(shouldEndLiveSessionOnEscape(flipping), true);
    assert.equal(keyReads, 1);
  });
});
