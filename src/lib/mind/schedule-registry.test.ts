
import assert from "node:assert/strict";
import test from "node:test";
import { archiveSchedule, cancelSchedule, duplicateSchedule, filterScheduleRegistry, restoreSchedule, type ScheduleJob } from "./fleet.ts";

function job(overrides: Partial<ScheduleJob>): ScheduleJob {
  return {
    id: "job", kind: "agent", name: "Research", agentId: "agent-1", intervalMinutes: 60,
    nextRunAt: "2026-12-12T12:00:00.000Z", lastRunAt: null, enabled: true, lastError: "",
    timeZone: "UTC", clockHour: null, clockMinute: null, leaseWorker: null, leaseUntil: null, lastStatus: "",
    ...overrides,
  };
}



test("schedule cancellation, archive, restore, and duplication preserve history without reactivating work", () => {
  const now = "2026-12-13T00:00:00.000Z";
  const original = job({
    id: "source", occurrences: [{ id: "occ-1", dueAt: "2026-12-12T12:00:00.000Z", state: "completed", updatedAt: now, detail: "Verified" }],
    lastRunAt: "2026-12-12T12:05:00.000Z", lastStatus: "ran", oneTime: false,
  });
  const base = { schedules: [original] } as unknown as Parameters<typeof cancelSchedule>[0];
  const cancelled = cancelSchedule(base, "source", now);
  assert.equal(cancelled.schedules[0]?.enabled, false);
  assert.equal(cancelled.schedules[0]?.cancelledAt, now);
  assert.equal(cancelled.schedules[0]?.occurrences?.length, 1);
  const archived = archiveSchedule(cancelled, "source", now);
  assert.equal(archived.schedules[0]?.archivedAt, now);
  assert.deepEqual(filterScheduleRegistry(archived.schedules, "all", "archived", now).map(item => item.id), ["source"]);
  const restored = restoreSchedule(archived, "source");
  assert.equal(restored.schedules[0]?.archivedAt, undefined);
  assert.equal(restored.schedules[0]?.cancelledAt, undefined);
  assert.equal(restored.schedules[0]?.enabled, false);
  const duplicated = duplicateSchedule(restored, "source", now);
  const copy = duplicated.schedules[0]!;
  assert.notEqual(copy.id, "source");
  assert.equal(copy.enabled, false);
  assert.equal(copy.lastRunAt, null);
  assert.equal(copy.lastStatus, "");
  assert.equal(copy.occurrences?.length, 0);
  assert.equal(copy.cancelledAt, undefined);
  assert.equal(copy.archivedAt, undefined);
  assert.ok(Date.parse(copy.nextRunAt) > Date.parse(now));
});

test("archiving a schedule with an active lease is refused", () => {
  const now = "2026-12-13T00:00:00.000Z";
  const active = job({ id: "running", leaseUntil: "2026-12-13T00:05:00.000Z" });
  const base = { schedules: [active] } as unknown as Parameters<typeof archiveSchedule>[0];
  assert.equal(archiveSchedule(base, "running", now).schedules[0]?.archivedAt, undefined);
});

test("schedule registry exposes upcoming, running, and approval-required records from real schedule state", () => {
  const now = "2026-12-13T00:00:00.000Z";
  const rows = [
    job({ id: "upcoming", nextRunAt: "2026-12-13T02:00:00.000Z" }),
    job({ id: "later", nextRunAt: "2026-12-15T02:00:00.000Z" }),
    job({ id: "running", leaseWorker: "worker-1", leaseUntil: "2026-12-13T00:05:00.000Z" }),
    job({ id: "approval", recoveryPending: true }),
    job({ id: "cancelled", enabled: false, cancelledAt: now }),
    job({ id: "archived", enabled: false, archivedAt: now }),
    job({ id: "expired-lease", leaseWorker: "worker-2", leaseUntil: "2026-12-12T23:59:00.000Z" }),
  ];
  assert.deepEqual(filterScheduleRegistry(rows, "all", "upcoming", now).map(item => item.id), ["upcoming"]);
  assert.deepEqual(filterScheduleRegistry(rows, "all", "running", now).map(item => item.id), ["running"]);
  assert.deepEqual(filterScheduleRegistry(rows, "all", "requires_approval", now).map(item => item.id), ["approval"]);
  assert.deepEqual(filterScheduleRegistry(rows, "all", "cancelled", now).map(item => item.id), ["cancelled"]);
  assert.deepEqual(filterScheduleRegistry(rows, "all", "archived", now).map(item => item.id), ["archived"]);
  assert.equal(rows.length, 7, "filtering must not mutate saved schedules");
});

test("schedule registry filters categories and lifecycle states without mutating the source", () => {
  const rows = [
    job({ id: "active" }),
    job({ id: "paused", enabled: false }),
    job({ id: "failed", lastStatus: "failed", lastError: "Provider unavailable" }),
    job({ id: "completed-reminder", kind: "reminder", agentId: null, enabled: false, lastStatus: "ran", oneTime: true }),
  ];
  assert.deepEqual(filterScheduleRegistry(rows, "agent", "active").map(item => item.id), ["active"]);
  assert.deepEqual(filterScheduleRegistry(rows, "all", "paused").map(item => item.id), ["paused"]);
  assert.deepEqual(filterScheduleRegistry(rows, "all", "failed").map(item => item.id), ["failed"]);
  assert.deepEqual(filterScheduleRegistry(rows, "reminder", "completed").map(item => item.id), ["completed-reminder"]);
  assert.equal(rows.length, 4);
});
