import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { levelToBarPercents, meterValue, rmsFromFloatSamples, rmsFromTimeDomain } from "./level.ts";

describe("voice level meter math", () => {
  it("returns 0 for empty or silence byte buffers", () => {
    assert.equal(rmsFromTimeDomain([]), 0);
    assert.equal(rmsFromTimeDomain(new Array(32).fill(128)), 0);
  });

  it("rises for loud time-domain bytes", () => {
    const loud = new Array(32).fill(0).map((_, i) => (i % 2 === 0 ? 0 : 255));
    assert.ok(rmsFromTimeDomain(loud) > 0.5);
  });

  it("computes float RMS and clamps meterValue", () => {
    assert.equal(rmsFromFloatSamples([]), 0);
    assert.ok(rmsFromFloatSamples([1, -1, 1, -1]) > 0.9);
    assert.equal(meterValue(false, 0.9), 0);
    assert.equal(meterValue(true, 1.5), 1);
    assert.equal(meterValue(true, Number.NaN), 0);
  });

  it("maps level to bar percents with idle-flat via meterValue", () => {
    const idle = levelToBarPercents(meterValue(false, 0.8), 5);
    assert.equal(idle.length, 5);
    assert.ok(idle.every((h) => h <= 12));
    const live = levelToBarPercents(meterValue(true, 0.8), 5);
    assert.ok(Math.max(...live) > Math.max(...idle));
  });

  it("guards null/malformed buffers, non-finite samples, and invalid bar counts", () => {
    assert.equal(rmsFromTimeDomain(null as unknown as ArrayLike<number>), 0);
    assert.equal(rmsFromTimeDomain({ length: Number.NaN } as unknown as ArrayLike<number>), 0);
    assert.equal(rmsFromTimeDomain([Number.NaN, Number.POSITIVE_INFINITY, 128, 128]), 0);
    assert.ok(Number.isFinite(rmsFromTimeDomain([Number.NaN, 255, 0, -999, 999])));

    assert.equal(rmsFromFloatSamples(undefined as unknown as ArrayLike<number>), 0);
    assert.equal(rmsFromFloatSamples({ length: -4 } as unknown as ArrayLike<number>), 0);
    assert.equal(rmsFromFloatSamples([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]), 0);
    assert.ok(rmsFromFloatSamples([Number.NaN, 0.8, -0.8, Number.POSITIVE_INFINITY]) > 0.5);

    assert.deepEqual(levelToBarPercents(0.5, 0), []);
    assert.deepEqual(levelToBarPercents(0.5, -3), []);
    assert.equal(levelToBarPercents(0.5, Number.NaN).length, 5);
    assert.equal(levelToBarPercents(0.5, Number.POSITIVE_INFINITY).length, 5);
    assert.equal(levelToBarPercents(0.5, 999).length, 128);
    assert.equal(levelToBarPercents(0.5, 3.9).length, 3);
  });

  it("guards extreme finite float overflow, hostile array getters, and non-boolean listening (Cycle 670)", () => {
    assert.equal(rmsFromFloatSamples([1e200, -1e200]), 1);
    const hostileLen = {
      get length(): number {
        throw new Error("boom");
      },
    } as unknown as ArrayLike<number>;
    assert.equal(rmsFromTimeDomain(hostileLen), 0);
    assert.equal(rmsFromFloatSamples(hostileLen), 0);
    const hostileIdx = {
      length: 2,
      get 0(): number {
        throw new Error("boom");
      },
    } as unknown as ArrayLike<number>;
    assert.equal(rmsFromTimeDomain(hostileIdx), 0);
    assert.equal(rmsFromFloatSamples(hostileIdx), 0);
    assert.equal(meterValue("yes" as unknown as boolean, 0.8), 0);
  });
  it("uses full dynamic range for 1-bar meters and ignores throwing valueOf elements (cycle 699)", () => {
    assert.deepEqual(levelToBarPercents(0, 1), [8]);
    assert.deepEqual(levelToBarPercents(1, 1), [100]);
    assert.deepEqual(levelToBarPercents(0.5, 0.5), []);

    const hostileElem = {
      valueOf() {
        throw new Error("coercion boom");
      },
    } as unknown as number;
    assert.equal(rmsFromTimeDomain([hostileElem, 128]), 0);
    assert.equal(rmsFromFloatSamples([hostileElem, 0]), 0);
  });
});
