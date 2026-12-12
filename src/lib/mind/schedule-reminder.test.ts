import assert from "node:assert/strict";
import test from "node:test";
import { addReminderSchedule, runDueSchedules } from "./fleet.ts";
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
