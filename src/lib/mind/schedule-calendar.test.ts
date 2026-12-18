import assert from "node:assert/strict";
import test from "node:test";
import { groupScheduleCalendarItems, scheduleCalendarDayKey, scheduleCalendarDays, scheduleRecurrenceLabel, shiftScheduleCalendarAnchor } from "./schedule-calendar.ts";
test("month calendar starts on Monday and always renders six complete weeks", () => {
  const days = scheduleCalendarDays("2026-12-13", "month");
  assert.equal(days.length, 42); assert.equal(days[0]?.key, "2026-11-30"); assert.equal(days[1]?.key, "2026-12-01");
  assert.equal(days[41]?.key, "2027-01-10"); assert.equal(days[1]?.inMonth, true); assert.equal(days[0]?.inMonth, false);
});
test("day, week, and agenda views use stable date ranges", () => {
  assert.deepEqual(scheduleCalendarDays("2026-12-13", "day").map(day => day.key), ["2026-12-13"]);
  const week = scheduleCalendarDays("2026-12-13", "week"); assert.equal(week[0]?.key, "2026-12-07"); assert.equal(week[6]?.key, "2026-12-13");
  const agenda = scheduleCalendarDays("2026-12-13", "agenda"); assert.equal(agenda.length, 30); assert.equal(agenda[0]?.key, "2026-12-13"); assert.equal(agenda[29]?.key, "2027-01-11");
});
test("calendar navigation clamps month-end dates and advances by the selected view", () => {
  assert.equal(shiftScheduleCalendarAnchor("2026-01-31", "month", 1), "2026-02-28");
  assert.equal(shiftScheduleCalendarAnchor("2026-12-13", "week", 1), "2026-12-20");
  assert.equal(shiftScheduleCalendarAnchor("2026-12-13", "agenda", -1), "2026-11-13");
  assert.equal(shiftScheduleCalendarAnchor("2026-12-13", "day", -1), "2026-12-12");
});
test("calendar groups items in the selected timezone and sorts events by time", () => {
  assert.equal(scheduleCalendarDayKey("2026-12-13T01:00:00.000Z", "America/Los_Angeles"), "2026-12-12");
  const grouped = groupScheduleCalendarItems([
    { id: "late", kind: "schedule", title: "Later", at: "2026-12-13T18:00:00.000Z", status: "Active" },
    { id: "early", kind: "suggestion", title: "Earlier", at: "2026-12-13T09:00:00.000Z", status: "Draft" },
    { id: "invalid", kind: "schedule", title: "Invalid", at: "not-a-date", status: "Active" },
  ], "UTC");
  assert.deepEqual(grouped["2026-12-13"]?.map(item => item.id), ["early", "late"]); assert.equal(grouped["2026-12-13"]?.length, 2);
});

test("calendar recurrence labels reflect the actual configured interval", () => {
  assert.equal(scheduleRecurrenceLabel({ oneTime: true, intervalMinutes: 60 }), undefined);
  assert.equal(scheduleRecurrenceLabel({ oneTime: false, intervalMinutes: 60, clockHour: null }), "Repeats hourly");
  assert.equal(scheduleRecurrenceLabel({ oneTime: false, intervalMinutes: 120, clockHour: null }), "Repeats every 2 hours");
  assert.equal(scheduleRecurrenceLabel({ oneTime: false, intervalMinutes: 1440, clockHour: 9 }), "Repeats daily");
  assert.equal(scheduleRecurrenceLabel({ oneTime: false, intervalMinutes: 10080, clockWeekday: 1 }), "Repeats weekly on Mon");
  assert.equal(scheduleRecurrenceLabel({ oneTime: false, intervalMinutes: 2880, clockHour: null }), "Repeats every 2 days");
  assert.equal(scheduleRecurrenceLabel({ oneTime: false, intervalMinutes: 90, clockHour: null }), "Repeats every 90 minutes");
});

test("calendar recurrence labels expose selected weekly weekdays", () => {
  assert.equal(scheduleRecurrenceLabel({ oneTime: false, intervalMinutes: 10080, clockWeekdays: [1, 3, 5] }), "Repeats on Mon, Wed, Fri");
  assert.equal(scheduleRecurrenceLabel({ oneTime: false, intervalMinutes: 10080, clockWeekdays: [4] }), "Repeats weekly on Thu");
  assert.equal(scheduleRecurrenceLabel({ oneTime: false, intervalMinutes: 10080, clockWeekdays: [1, 1, 9, -1] }), "Repeats weekly on Mon");
});

test("calendar recurrence labels expose monthly and yearly dates", () => {
  assert.equal(scheduleRecurrenceLabel({ oneTime: false, intervalMinutes: 1440, clockDayOfMonth: 31 }), "Repeats monthly on day 31");
  assert.equal(scheduleRecurrenceLabel({ oneTime: false, intervalMinutes: 1440, clockDayOfMonth: 29, clockMonth: 2 }), "Repeats yearly on 2/29");
});

test("calendar labels recurring agent schedules whose one-time flag is absent", () => {
  assert.equal(scheduleRecurrenceLabel({ intervalMinutes: 60, clockHour: null }), "Repeats hourly");
  assert.equal(scheduleRecurrenceLabel({ intervalMinutes: 1440, clockHour: 9 }), "Repeats daily");
  assert.equal(scheduleRecurrenceLabel({ intervalMinutes: 10080, clockWeekday: 2 }), "Repeats weekly on Tue");
});


test("calendar recurrence labels expose monthly and yearly dates", () => {
  assert.equal(scheduleRecurrenceLabel({ oneTime: false, intervalMinutes: 1440, clockHour: 10, clockDayOfMonth: 31 }), "Repeats monthly on day 31");
  assert.equal(scheduleRecurrenceLabel({ oneTime: false, intervalMinutes: 1440, clockHour: 10, clockDayOfMonth: 29, clockMonth: 2 }), "Repeats yearly on 2/29");
});
