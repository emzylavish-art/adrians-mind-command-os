import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { nexusRelativeDelay, nexusRelativeTime } from "./relative-time.ts";

const NOW = Date.parse("2026-12-16T12:00:00.000Z");

describe("nexusRelativeTime", () => {
  it("labels sub-second and future timestamps as just now", () => {
    assert.equal(nexusRelativeTime(NOW, NOW), "just now");
    assert.equal(nexusRelativeTime(NOW - 999, NOW), "just now");
    assert.equal(nexusRelativeTime(NOW + 5000, NOW), "just now");
  });
  it("steps through seconds, minutes, hours and days at exact boundaries", () => {
    assert.equal(nexusRelativeTime(NOW - 1000, NOW), "1s ago");
    assert.equal(nexusRelativeTime(NOW - 45_000, NOW), "45s ago");
    assert.equal(nexusRelativeTime(NOW - 59_999, NOW), "59s ago");
    assert.equal(nexusRelativeTime(NOW - 60_000, NOW), "1m ago");
    assert.equal(nexusRelativeTime(NOW - 125_000, NOW), "2m ago");
    assert.equal(nexusRelativeTime(NOW - 3_599_999, NOW), "59m ago");
    assert.equal(nexusRelativeTime(NOW - 3_600_000, NOW), "1h ago");
    assert.equal(nexusRelativeTime(NOW - 86_399_999, NOW), "23h ago");
    assert.equal(nexusRelativeTime(NOW - 86_400_000, NOW), "1d ago");
    assert.equal(nexusRelativeTime(NOW - 172_800_000, NOW), "2d ago");
  });
  it("accepts Date and ISO string inputs and refuses to invent ages", () => {
    assert.equal(nexusRelativeTime(new Date(NOW - 60_000), NOW), "1m ago");
    assert.equal(nexusRelativeTime("2026-12-16T11:59:00.000Z", NOW), "1m ago");
    assert.equal(nexusRelativeTime("not-a-date", NOW), "time unknown");
    assert.equal(nexusRelativeTime(Number.NaN, NOW), "time unknown");
  });
});

describe("nexusRelativeDelay", () => {
  it("wakes on the next second boundary inside the first minute", () => {
    assert.equal(nexusRelativeDelay(NOW - 0, NOW), 1000);
    assert.equal(nexusRelativeDelay(NOW - 400, NOW), 600);
    assert.equal(nexusRelativeDelay(NOW - 30_400, NOW), 600);
  });
  it("wakes on minute, hour and day boundaries beyond the first minute", () => {
    assert.equal(nexusRelativeDelay(NOW - 90_000, NOW), 30_000);
    assert.equal(nexusRelativeDelay(NOW - 3_600_000, NOW), 3_600_000);
    assert.equal(nexusRelativeDelay(NOW - 86_400_000, NOW), 86_400_000);
  });
  it("keeps delays positive and bounded for every input", () => {
    for (const offset of [0, 1500, 59_999, 120_000, 7_200_000, 90_000_000]) {
      const delay = nexusRelativeDelay(NOW - offset, NOW);
      assert.ok(delay > 0 && delay <= 86_400_000, `delay ${delay} out of bounds for ${offset}`);
    }
    assert.equal(nexusRelativeDelay("not-a-date", NOW), 60_000);
  });
});
