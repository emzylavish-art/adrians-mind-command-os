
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
