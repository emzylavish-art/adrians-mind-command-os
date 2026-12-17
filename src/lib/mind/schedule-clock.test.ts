import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clockDateParts, clockParts, clockZone, nextClock, nextMonthlyClock, nextWeeklyClock, nextYearlyClock, zoneIsValid } from "./schedule-clock.ts";
import { scheduleRecovery } from "./schedule-recovery.ts";
import { scheduleOccurrences } from "./schedule-policy.ts";

describe("schedule clock", () => {
  it("picks the next 08:00 in a real time zone and rejects a fake zone name", () => {
    assert.equal(zoneIsValid("America/Chicago"), true);
    assert.equal(zoneIsValid("Not/AZone"), false);
    const next = nextClock("2026-04-01T12:00:00.000Z", "America/Chicago", 8, 0);
    assert.equal(next.zone, "America/Chicago");
    const when = new Date(next.at);
    const hour = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hourCycle: "h23", hour: "2-digit" }).format(when);
    assert.equal(hour, "08");
    assert.ok(when.getTime() > Date.parse("2026-04-01T12:00:00.000Z"));
    assert.equal(clockZone("Not/AZone").ok, false);
    assert.throws(() => nextClock("2026-04-01T12:00:00.000Z", "Not/AZone", 8, 0), /Enter a valid time zone/);
    const job = { nextRunAt: "2026-04-01T12:00:00.000Z", intervalMinutes: 1440, timeZone: "Not/AZone", clockHour: 8, clockMinute: 0 };
    assert.deepEqual(scheduleRecovery(job, "2026-04-02T12:00:00.000Z"), { dueCount: 0, nextRunAt: job.nextRunAt, overdue: false });
    assert.equal(scheduleOccurrences(job, "2026-04-02T12:00:00.000Z").occurrences.length, 0);
    assert.equal(scheduleOccurrences(job, "2026-04-02T12:00:00.000Z").nextRunAt, job.nextRunAt);
  });
});

it("aligns to the minute and runs once per local date on clock rollback", () => {
  assert.equal(nextClock("2026-04-01T12:59:58.123Z", "Africa/Lagos", 14, 0).at, "2026-04-01T13:00:00.000Z");
  assert.equal(nextClock("2026-11-01T05:30:00Z", "America/New_York", 1, 30, "2026-11-01T05:30:00Z").at, "2026-11-02T06:30:00.000Z");
});


it("keeps daily and weekly reminders at their selected local wall-clock time across DST", () => {
  const selected = "2026-10-25T14:30:00.000Z"; // 10:30 in New York before the fall-back transition
  const parts = clockParts(selected, "America/New_York");
  assert.deepEqual(parts, { hour: 10, minute: 30, weekday: 0 });
  const weekly = nextWeeklyClock(selected, "America/New_York", parts.weekday, parts.hour, parts.minute);
  assert.equal(weekly.at, "2026-11-01T15:30:00.000Z"); // still 10:30 local after DST ends
  const daily = nextClock("2026-10-31T14:30:00.000Z", "America/New_York", 10, 30, "2026-10-31T14:30:00.000Z");
  assert.equal(daily.at, "2026-11-01T15:30:00.000Z");
});


it("advances weekly calendar occurrences at the same local time across daylight saving", () => {
  const selected = "2026-10-25T14:30:00.000Z";
  const parts = clockParts(selected, "America/New_York");
  const result = scheduleOccurrences({
    nextRunAt: selected, intervalMinutes: 10_080, timeZone: "America/New_York",
    clockHour: parts.hour, clockMinute: parts.minute, clockWeekday: parts.weekday, missedPolicy: "latest",
  }, "2026-11-01T16:00:00.000Z");
  assert.deepEqual(result.occurrences, ["2026-11-01T15:30:00.000Z"]);
  assert.equal(result.nextRunAt, "2026-11-08T15:30:00.000Z");
  assert.equal(clockParts(result.nextRunAt, "America/New_York").hour, 10);
  assert.equal(clockParts(result.nextRunAt, "America/New_York").minute, 30);
});


it("does not repeat a weekly reminder in the duplicated hour when clocks fall back", () => {
  const first = "2026-11-01T05:30:00.000Z"; // first 01:30 in New York (EDT)
  const afterSecond = "2026-11-01T06:45:00.000Z"; // after the repeated 01:30 (EST)
  assert.equal(
    nextWeeklyClock(first, "America/New_York", 0, 1, 30).at,
    "2026-11-08T06:30:00.000Z",
  );
  const result = scheduleOccurrences({
    nextRunAt: first, intervalMinutes: 10_080, timeZone: "America/New_York",
    clockHour: 1, clockMinute: 30, clockWeekday: 0, missedPolicy: "latest",
  }, afterSecond);
  assert.deepEqual(result.occurrences, [first]);
  assert.equal(result.nextRunAt, "2026-11-08T06:30:00.000Z");
});


it("advances selected weekdays in local time and skips unselected dates", () => {
  const start = "2026-10-25T14:30:00.000Z"; // Sunday, 10:30 in New York
  assert.equal(nextWeeklyClock(start, "America/New_York", [1, 3, 5], 10, 30).at, "2026-10-26T14:30:00.000Z");
  const result = scheduleOccurrences({
    nextRunAt: "2026-10-26T14:30:00.000Z", intervalMinutes: 10_080, timeZone: "America/New_York",
    clockHour: 10, clockMinute: 30, clockWeekdays: [1, 3, 5], missedPolicy: "latest",
  }, "2026-10-28T14:45:00.000Z");
  assert.deepEqual(result.occurrences, ["2026-10-28T14:30:00.000Z"]);
  assert.equal(result.nextRunAt, "2026-10-30T14:30:00.000Z");
});


it("advances monthly reminders on the selected day and clamps short months", () => {
  const february = nextMonthlyClock("2026-01-31T14:00:00.000Z", "America/New_York", 31, 9, 0);
  assert.equal(february.at, "2026-02-28T14:00:00.000Z");
  const march = nextMonthlyClock(february.at, "America/New_York", 31, 9, 0);
  assert.equal(march.at, "2026-03-31T13:00:00.000Z");
  assert.throws(() => nextMonthlyClock("2026-01-01T00:00:00.000Z", "UTC", 32, 9, 0), /valid monthly schedule/);
});

it("advances yearly reminders across DST and leap-year boundaries", () => {
  const fallBack = nextYearlyClock("2026-10-01T12:00:00.000Z", "America/New_York", 11, 1, 1, 30);
  assert.equal(fallBack.at, "2026-11-01T05:30:00.000Z");
  const nextYear = nextYearlyClock(fallBack.at, "America/New_York", 11, 1, 1, 30);
  assert.equal(nextYear.at, "2027-11-01T05:30:00.000Z");
  const leapDay = nextYearlyClock("2025-01-01T00:00:00.000Z", "UTC", 2, 29, 9, 0);
  assert.equal(leapDay.at, "2025-02-28T09:00:00.000Z");
  assert.throws(() => nextYearlyClock("2026-01-01T00:00:00.000Z", "UTC", 13, 1, 9, 0), /valid yearly schedule/);
});


it("preserves monthly day and yearly month/day in local time across DST and leap years", () => {
  const january = "2026-01-31T15:30:00.000Z";
  assert.deepEqual(clockDateParts(january, "America/New_York"), { year: 2026, month: 1, day: 31 });
  const february = nextMonthlyClock(january, "America/New_York", 31, 10, 30);
  assert.equal(february.at, "2026-02-28T15:30:00.000Z");
  assert.equal(nextMonthlyClock(february.at, "America/New_York", 31, 10, 30).at, "2026-03-31T14:30:00.000Z");
  const leapDay = "2028-02-29T15:30:00.000Z";
  assert.equal(nextYearlyClock(leapDay, "America/New_York", 2, 29, 10, 30).at, "2029-02-28T15:30:00.000Z");
});
