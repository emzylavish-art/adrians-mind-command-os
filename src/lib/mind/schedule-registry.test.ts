
import assert from "node:assert/strict";
import test from "node:test";
import { filterScheduleRegistry, type ScheduleJob } from "./fleet.ts";

function job(overrides: Partial<ScheduleJob>): ScheduleJob {
  return {
    id: "job", kind: "agent", name: "Research", agentId: "agent-1", intervalMinutes: 60,
    nextRunAt: "2026-12-12T12:00:00.000Z", lastRunAt: null, enabled: true, lastError: "",
    timeZone: "UTC", clockHour: null, clockMinute: null, leaseWorker: null, leaseUntil: null, lastStatus: "",
    ...overrides,
  };
}


test("schedule registry exposes upcoming, running, and approval-required records from real schedule state", () => {
  const now = "2026-12-13T00:00:00.000Z";
  const rows = [
    job({ id: "upcoming", nextRunAt: "2026-12-13T02:00:00.000Z" }),
    job({ id: "later", nextRunAt: "2026-12-15T02:00:00.000Z" }),
    job({ id: "running", leaseWorker: "worker-1", leaseUntil: "2026-12-13T00:05:00.000Z" }),
    job({ id: "approval", recoveryPending: true }),
    job({ id: "expired-lease", leaseWorker: "worker-2", leaseUntil: "2026-12-12T23:59:00.000Z" }),
  ];
  assert.deepEqual(filterScheduleRegistry(rows, "all", "upcoming", now).map(item => item.id), ["upcoming"]);
  assert.deepEqual(filterScheduleRegistry(rows, "all", "running", now).map(item => item.id), ["running"]);
  assert.deepEqual(filterScheduleRegistry(rows, "all", "requires_approval", now).map(item => item.id), ["approval"]);
  assert.equal(rows.length, 5, "filtering must not mutate saved schedules");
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
