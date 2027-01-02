import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clampFloatingPosition,
  floatingStorageKey,
  isDragExceeded,
  nudgeFloatingPosition,
  parseStoredFloatingPosition,
} from "./movable-floating.ts";

test("clampFloatingPosition keeps widgets strictly inside desktop and mobile viewports", () => {
  assert.deepEqual(clampFloatingPosition({ left: -40, top: -20 }, 120, 44, 390, 844), {
    left: 6,
    top: 6,
  });
  assert.deepEqual(clampFloatingPosition({ left: 999, top: 1200 }, 120, 44, 390, 844), {
    left: 264,
    top: 794,
  });
  assert.deepEqual(clampFloatingPosition({ left: 100, top: 200 }, 500, 400, 390, 844), {
    left: 6,
    top: 200,
  });
  assert.deepEqual(clampFloatingPosition({ left: Number.NaN, top: Number.POSITIVE_INFINITY }, 80, 40, 1440, 900), {
    left: 6,
    top: 6,
  });
});

test("isDragExceeded separates taps from intentional drags", () => {
  assert.equal(isDragExceeded(100, 100, 103, 104), false);
  assert.equal(isDragExceeded(100, 100, 106, 100), true);
  assert.equal(isDragExceeded(100, 100, 104, 105), true);
});

test("parseStoredFloatingPosition validates persisted coordinates safely", () => {
  assert.equal(floatingStorageKey("Nyx · Router"), "amcos.float-pos.v1.nyx---router");
  assert.deepEqual(parseStoredFloatingPosition('{"left":124,"top":310}'), { left: 124, top: 310 });
  assert.equal(parseStoredFloatingPosition('{"left":"bad","top":10}'), null);
  assert.equal(parseStoredFloatingPosition("not-json"), null);
  assert.equal(parseStoredFloatingPosition(null), null);
});

test("nudgeFloatingPosition supports arrow keys and shift acceleration", () => {
  assert.deepEqual(nudgeFloatingPosition({ left: 50, top: 50 }, "ArrowRight"), { left: 66, top: 50 });
  assert.deepEqual(nudgeFloatingPosition({ left: 50, top: 50 }, "ArrowUp", true), { left: 50, top: 10 });
  assert.equal(nudgeFloatingPosition({ left: 50, top: 50 }, "Enter"), null);
});
