import assert from "node:assert/strict";
import test from "node:test";
import { addReminderSchedule, runDueSchedules, updateReminderSchedule } from "./fleet.ts";
import { emptyWorkspace } from "./workspace.ts";

test("approved one-time reminders execute without an agent and emit an in-app activity receipt", () => {
  const now = "2026-12-11T10:00:00.000Z";
  const dueAt = "2026-12-11T11:00:00.000Z";
  const created = addReminderSchedule(emptyWorkspace(), "Call the dentist", dueAt, "UTC", "Call the dentist about the appointment.", "suggestion-1", now);
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.equal(created.job.kind, "reminder");
  assert.equal(created.job.agentId, null);
  assert.equal(created.job.enabled, true);
  const ran = runDueSchedules(created.ws, dueAt, "hosted-worker");
  const reminder = ran.schedules.find(job => job.id === created.job.id);
  assert.equal(reminder?.enabled, false);
  assert.equal(reminder?.lastStatus, "ran");
  assert.equal(reminder?.occurrences?.[0]?.state, "completed");
  assert.equal(ran.audit[0]?.action, "schedule_reminder_due");
  assert.equal(ran.audit[0]?.result, "Call the dentist about the appointment.");
});

test("one-time reminder creation rejects past dates and invalid time zones", () => {
  const ws = emptyWorkspace();
  assert.equal(addReminderSchedule(ws, "Late", "2026-12-10T10:00:00.000Z", "UTC", "", undefined, "2026-12-11T10:00:00.000Z").ok, false);
  assert.equal(addReminderSchedule(ws, "Bad zone", "2026-12-12T10:00:00.000Z", "Not/AZone", "", undefined, "2026-12-11T10:00:00.000Z").ok, false);
});

test("approving the same suggestion twice is idempotent and does not create duplicate reminders", () => {
  const ws = emptyWorkspace();
  const now = "2026-12-11T10:00:00.000Z";
  const due = "2026-12-11T11:00:00.000Z";
  const first = addReminderSchedule(ws, "Call the dentist", due, "UTC", "Call about the appointment.", "suggestion-42", now);
  assert.equal(first.ok, true);
  if (!first.ok) return;
  const second = addReminderSchedule(first.ws, "Call the dentist", due, "UTC", "Call about the appointment.", "suggestion-42", now);
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.job.id, first.job.id);
  assert.equal(second.ws.schedules.length, 1);
});

test("an equivalent active reminder is rejected instead of duplicated", () => {
  const now = "2026-12-11T10:00:00.000Z";
  const due = "2026-12-11T11:00:00.000Z";
  const first = addReminderSchedule(emptyWorkspace(), "Call the dentist", due, "UTC", "", "suggestion-1", now);
  assert.equal(first.ok, true);
  if (!first.ok) return;
  const duplicate = addReminderSchedule(first.ws, "call the dentist", "2026-12-11T11:05:00.000Z", "UTC", "", "suggestion-2", now);
  assert.equal(duplicate.ok, false);
});

test("reminder creation rejects conflicting active schedule times", () => {
  const now = "2026-12-11T10:00:00.000Z";
  const first = addReminderSchedule(emptyWorkspace(), "Call the dentist", "2026-12-11T11:00:00.000Z", "UTC", "", "suggestion-1", now);
  assert.equal(first.ok, true);
  if (!first.ok) return;
  const conflict = addReminderSchedule(first.ws, "Send the invoice", "2026-12-11T11:03:00.000Z", "UTC", "", "suggestion-2", now);
  assert.equal(conflict.ok, false);
  if (!conflict.ok) assert.match(conflict.error, /schedule is due within five minutes/i);
});

test("editing an approved reminder preserves its identity and delivery history", () => {
  const now = "2026-12-11T10:00:00.000Z";
  const dueAt = "2026-12-11T11:00:00.000Z";
  const created = addReminderSchedule(emptyWorkspace(), "Call the dentist", dueAt, "UTC", "Original details.", "suggestion-edit", now);
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const delivered = runDueSchedules(created.ws, dueAt, "hosted-worker");
  const edit = updateReminderSchedule(delivered, created.job.id, {
    name: "Call the dentist again",
    reminderText: "Ask about the follow-up appointment.",
    dueAt: "2026-12-14T15:30:00.000Z",
    timeZone: "America/New_York",
    recurrenceMinutes: 10_080,
    recurrenceKind: "weekly",
    notificationMethod: "push",
  }, "2026-12-12T10:00:00.000Z");
  assert.equal(edit.ok, true);
  if (!edit.ok) return;
  assert.equal(edit.job.id, created.job.id);
  assert.equal(edit.job.name, "Call the dentist again");
  assert.equal(edit.job.enabled, true);
  assert.equal(edit.job.oneTime, false);
  assert.equal(edit.job.notificationMethod, "push");
  assert.equal(edit.job.occurrences?.length, 1);
  assert.equal(edit.job.lastRunAt, dueAt);
  assert.equal(edit.job.occurrences?.[0]?.state, "completed");
  assert.equal(edit.ws.schedules.length, 1);
});

test("reminder editing rejects invalid times, time zones, weekday anchors and schedule conflicts", () => {
  const now = "2026-12-11T10:00:00.000Z";
  const created = addReminderSchedule(emptyWorkspace(), "First", "2026-12-11T11:00:00.000Z", "UTC", "", "first", now);
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const base = {
    name: "First edited",
    reminderText: "",
    dueAt: "2026-12-14T15:30:00.000Z",
    timeZone: "UTC",
    recurrenceMinutes: 10_080,
    recurrenceKind: "selected_weekdays" as const,
    recurrenceDays: [1],
    notificationMethod: "in_app" as const,
  };
  assert.equal(updateReminderSchedule(created.ws, created.job.id, { ...base, dueAt: "2026-12-10T10:00:00.000Z" }, now).ok, false);
  assert.equal(updateReminderSchedule(created.ws, created.job.id, { ...base, timeZone: "Not/AZone" }, now).ok, false);
  assert.equal(updateReminderSchedule(created.ws, created.job.id, { ...base, dueAt: "2026-12-15T15:30:00.000Z" }, now).ok, false);
  assert.equal(updateReminderSchedule(created.ws, created.job.id, { ...base, recurrenceDays: [1, 1] }, now).ok, false);
  const second = addReminderSchedule(created.ws, "Second", "2026-12-14T15:32:00.000Z", "UTC", "", "second", now);
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(updateReminderSchedule(second.ws, created.job.id, { ...base, recurrenceKind: "once", recurrenceMinutes: 0, recurrenceDays: [] }, now).ok, false);
});
