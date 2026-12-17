import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyPinchToSpread,
  pinchDistance,
  pinchScale,
  recognizeSwipe,
  spatialKeyAction,
  spatialKeyEligible,
} from "./gestures.ts";

describe("spatial graph gestures", () => {
  it("pinch distance needs two touches and reports their span", () => {
    assert.equal(pinchDistance([{ id: 1, x: 0, y: 0 }]), null);
    const d = pinchDistance([
      { id: 1, x: 0, y: 0 },
      { id: 2, x: 30, y: 40 },
    ]);
    assert.equal(d, 50);
  });

  it("pinch scale is a ratio and ignores degenerate distances", () => {
    assert.equal(pinchScale(100, 150), 1.5);
    assert.equal(pinchScale(150, 100), 100 / 150);
    assert.equal(pinchScale(4, 6), null, "too-small distances are noise");
    assert.equal(pinchScale(null, 100), null);
  });

  it("spread explodes on pinch-out and gathers on pinch-in, clamped", () => {
    assert.ok(applyPinchToSpread(1, 1.4) > 1);
    assert.ok(applyPinchToSpread(1, 0.6) < 1);
    assert.equal(applyPinchToSpread(1, 99), 1.6);
    assert.equal(applyPinchToSpread(1, 0), 0);
  });

  it("recognizes fast horizontal swipes only", () => {
    const t0 = 1000;
    const right = [
      { x: 400, y: 300, time: t0 },
      { x: 520, y: 304, time: t0 + 160 },
    ];
    assert.equal(recognizeSwipe(right), "right");
    assert.equal(
      recognizeSwipe([
        { x: 520, y: 300, time: t0 },
        { x: 400, y: 300, time: t0 + 160 },
      ]),
      "left",
    );
    assert.equal(
      recognizeSwipe([
        { x: 400, y: 300, time: t0 },
        { x: 520, y: 420, time: t0 + 160 },
      ]),
      null,
      "mostly-vertical drags are not swipes",
    );
    assert.equal(
      recognizeSwipe([
        { x: 400, y: 300, time: t0 },
        { x: 520, y: 300, time: t0 + 900 },
      ]),
      null,
      "slow drags are not swipes",
    );
  });

  it("maps the bottom-bar keys without claiming plain r (camera reset stays)", () => {
    assert.equal(spatialKeyAction(" ", false, false), "morph-next");
    assert.equal(spatialKeyAction("c", false, false), "clean");
    assert.equal(spatialKeyAction("o", false, false), "orbit");
    assert.equal(spatialKeyAction("R", true, false), "record");
    assert.equal(spatialKeyAction("r", false, false), null, "plain r must remain camera reset");
    assert.equal(spatialKeyAction("[", false, false), "morph-prev");
    assert.equal(spatialKeyAction("]", false, false), "morph-next");
    assert.equal(spatialKeyAction("p", false, false), "pick-shape");
    assert.equal(spatialKeyAction("-", false, false), "spread-in");
    assert.equal(spatialKeyAction("_", false, false), "spread-in");
    assert.equal(spatialKeyAction("=", false, false), "spread-out");
    assert.equal(spatialKeyAction("+", false, false), "spread-out");
    assert.equal(spatialKeyAction("k", false, true), null, "cmd/ctrl chords stay with the OS palette");
  });

  it("never steals keystrokes from inputs or the command palette", () => {
    const input = { tagName: "INPUT" } as unknown as EventTarget;
    assert.equal(spatialKeyEligible(input, false), false);
    assert.equal(spatialKeyEligible(null, false), true);
    assert.equal(spatialKeyEligible(null, true), false);
  });
});
