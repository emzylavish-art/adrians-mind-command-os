import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { levelToBarPercents as coreLevelToBarPercents } from "../../../lib/mind/voice/levels.ts";
import {
  clampVoiceLevel,
  formatDictationElapsed,
  formatVoiceLevelAttr,
  levelToBarPercents,
  resolveVoiceLevel,
} from "./levels-presentational.ts";

describe("voice-ui/levels-presentational", () => {
  it("clamps levels to finite [0, 1] and maps non-finite / non-number to 0", () => {
    assert.equal(clampVoiceLevel(0.42), 0.42);
    assert.equal(clampVoiceLevel(-0.5), 0);
    assert.equal(clampVoiceLevel(2.5), 1);
    assert.equal(clampVoiceLevel(Number.NaN), 0);
    assert.equal(clampVoiceLevel(Number.POSITIVE_INFINITY), 0);
    assert.equal(clampVoiceLevel(Number.NEGATIVE_INFINITY), 0);
    assert.equal(clampVoiceLevel(undefined), 0);
    assert.equal(clampVoiceLevel("0.5"), 0);
  });

  it("resolveVoiceLevel falls back cleanly when input is omitted or non-finite", () => {
    assert.equal(resolveVoiceLevel(0.7, 0.45), 0.7);
    assert.equal(resolveVoiceLevel(2.5, 0.45), 1);
    assert.equal(resolveVoiceLevel(-1, 0.45), 0);
    assert.equal(resolveVoiceLevel(undefined, 0.45), 0.45);
    assert.equal(resolveVoiceLevel(Number.NaN, 0.45), 0.45);
    assert.equal(resolveVoiceLevel(Number.POSITIVE_INFINITY, 0.12), 0.12);
    assert.equal(resolveVoiceLevel(Number.NaN, Number.NaN), 0);
  });

  it("formatVoiceLevelAttr always produces a clamped finite 3-decimal string", () => {
    assert.equal(formatVoiceLevelAttr(0), "0.000");
    assert.equal(formatVoiceLevelAttr(0.3456), "0.346");
    assert.equal(formatVoiceLevelAttr(5), "1.000");
    assert.equal(formatVoiceLevelAttr(-2), "0.000");
    assert.equal(formatVoiceLevelAttr(Number.NaN), "0.000");
    assert.equal(formatVoiceLevelAttr(Number.POSITIVE_INFINITY), "0.000");
    assert.equal(formatVoiceLevelAttr(null), "0.000");
  });

  it("levelToBarPercents guards non-finite levels and extreme bar counts and matches core levels.ts", () => {
    assert.deepEqual(levelToBarPercents(0.5, 7), coreLevelToBarPercents(0.5, 7));
    assert.deepEqual(levelToBarPercents(Number.NaN, 7), coreLevelToBarPercents(0, 7));
    assert.deepEqual(levelToBarPercents(Number.POSITIVE_INFINITY, 5), coreLevelToBarPercents(0, 5));
    assert.deepEqual(levelToBarPercents(0.5, Number.NaN), coreLevelToBarPercents(0.5, 7));
    assert.deepEqual(levelToBarPercents(0.5, Number.POSITIVE_INFINITY), coreLevelToBarPercents(0.5, 7));
    assert.deepEqual(levelToBarPercents(0.5, -3), []);
    assert.deepEqual(levelToBarPercents(0.5, 0), []);
    assert.equal(levelToBarPercents(0.5, 3.9).length, 3);
    assert.equal(levelToBarPercents(0.5, 1_000_000).length, 128);
  });

  it("formatDictationElapsed formats whole m:ss and guards fractional, negative, and non-finite seconds", () => {
    assert.equal(formatDictationElapsed(0), "0:00");
    assert.equal(formatDictationElapsed(5), "0:05");
    assert.equal(formatDictationElapsed(65), "1:05");
    assert.equal(formatDictationElapsed(65.9), "1:05");
    assert.equal(formatDictationElapsed(3661.4), "61:01");
    assert.equal(formatDictationElapsed(-12), "0:00");
    assert.equal(formatDictationElapsed(Number.NaN), "0:00");
    assert.equal(formatDictationElapsed(Number.POSITIVE_INFINITY), "0:00");
    assert.equal(formatDictationElapsed(Number.NEGATIVE_INFINITY), "0:00");
    assert.equal(formatDictationElapsed(undefined), "0:00");
    assert.equal(formatDictationElapsed("12"), "0:00");
  });
});
