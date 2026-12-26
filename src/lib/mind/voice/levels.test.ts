import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { levelToBarPercents, rmsLevel } from "./levels.ts";

describe("voice levels", () => {
  it("returns 0 for silence", () => {
    assert.equal(rmsLevel(new Float32Array(64)), 0);
  });

  it("rises for a loud tone", () => {
    const samples = new Float32Array(64);
    for (let i = 0; i < samples.length; i++) samples[i] = i % 2 === 0 ? 0.9 : -0.9;
    assert.ok(rmsLevel(samples) > 0.5);
  });

  it("maps levels into bar percents", () => {
    const quiet = levelToBarPercents(0, 5);
    const loud = levelToBarPercents(1, 5);
    assert.equal(quiet.length, 5);
    assert.ok(loud.every((h, i) => h >= quiet[i]!));
  });

  it("raises bar heights as RMS level increases (overlay/dictation waveform)", () => {
    const a = levelToBarPercents(0.1, 7);
    const b = levelToBarPercents(0.55, 7);
    const c = levelToBarPercents(0.95, 7);
    assert.equal(a.length, 7);
    const sum = (xs: number[]) => xs.reduce((n, v) => n + v, 0);
    assert.ok(sum(b) > sum(a), "mid level bars taller than quiet");
    assert.ok(sum(c) > sum(b), "loud bars taller than mid");
    // Active listening should never collapse to the idle floor for every bar.
    assert.ok(c.some((h) => h > 50));
  });

  it("guards NaN/Infinity levels, malformed sample arrays, and invalid bar counts", () => {
    assert.equal(rmsLevel(null as unknown as ArrayLike<number>), 0);
    assert.equal(rmsLevel({ length: Number.NaN } as unknown as ArrayLike<number>), 0);
    const sparse = new Array<number>(4);
    sparse[1] = 0.5;
    assert.ok(Number.isFinite(rmsLevel(sparse)) && rmsLevel(sparse) > 0);
    assert.equal(rmsLevel([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]), 0);

    const nanBars = levelToBarPercents(Number.NaN, 7);
    assert.equal(nanBars.length, 7);
    assert.ok(nanBars.every((h) => Number.isFinite(h) && h === 12));
    assert.deepEqual(levelToBarPercents(Number.POSITIVE_INFINITY, 5), levelToBarPercents(0, 5));

    assert.deepEqual(levelToBarPercents(0.5, 0), []);
    assert.deepEqual(levelToBarPercents(0.5, -2), []);
    assert.equal(levelToBarPercents(0.5, Number.NaN).length, 7);
    assert.equal(levelToBarPercents(0.5, Number.POSITIVE_INFINITY).length, 7);
    assert.equal(levelToBarPercents(0.5, 500).length, 128);
  });

  it("guards extreme finite float overflow and hostile getters (Cycle 670)", () => {
    assert.equal(rmsLevel([1e200, -1e200]), 1);
    const hostileLen = {
      get length(): number {
        throw new Error("boom");
      },
    } as unknown as ArrayLike<number>;
    assert.equal(rmsLevel(hostileLen), 0);
    const hostileIdx = {
      length: 2,
      get 0(): number {
        throw new Error("boom");
      },
    } as unknown as ArrayLike<number>;
    assert.equal(rmsLevel(hostileIdx), 0);
  });
  it("uses full dynamic range for 1-bar waveforms and ignores throwing valueOf elements (cycle 699)", () => {
    assert.deepEqual(levelToBarPercents(0, 1), [12]);
    assert.deepEqual(levelToBarPercents(1, 1), [100]);
    assert.deepEqual(levelToBarPercents(0.5, 0.5), []);

    const hostileElem = {
      valueOf() {
        throw new Error("coercion boom");
      },
    } as unknown as number;
    assert.equal(rmsLevel([hostileElem, 0]), 0);
  });
});
