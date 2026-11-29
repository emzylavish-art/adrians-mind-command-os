import assert from "node:assert/strict";
import { test } from "node:test";
import { nextClock } from "./schedule-clock.ts";
import { scheduleOccurrences } from "./schedule-policy.ts";
import { scheduleRecovery } from "./schedule-recovery.ts";
import { tickSchedules, type TickJob, type TickLease } from "./schedule-worker.ts";

const now = "2026-04-01T12:30:00.000Z";
const job: TickJob = { id: "job", ownerId: "owner", enabled: true, nextRunAt: "2026-04-01T13:00:00+01:00", intervalMinutes: 1440, timeZone: "Africa/Lagos", clockHour: 13, clockMinute: 0 };

test("calendar recovery compares instants, not timestamp spelling", () => {
  const result = scheduleOccurrences({ ...job, missedPolicy: "all" }, now);
  assert.deepEqual(result.occurrences, [job.nextRunAt]);
  assert.equal(result.nextRunAt, "2026-04-02T12:00:00.000Z");
  assert.deepEqual(scheduleRecovery(job, now), { dueCount: 1, nextRunAt: result.nextRunAt, overdue: false });
  assert.deepEqual(scheduleOccurrences({ ...job, missedPolicy: "all" }, "2026-04-01T13:30:00+01:00"), result);
  assert.equal(scheduleOccurrences({ ...job, nextRunAt: "2026-04-01T10:00:00-04:00" }, now).occurrences.length, 0);
});

test("invalid clock inputs never become a new schedule at the machine clock", () => {
  assert.throws(() => nextClock("not a timestamp", "UTC", 8, 0), /invalid due time/);
  assert.throws(() => nextClock(now, "UTC", 8, 0, "invalid"), /invalid due time/);
  assert.throws(() => nextClock(now, "UTC", 24, 0), /valid clock hour and minute/);
  assert.throws(() => nextClock(now, "UTC", 8, 0.5), /valid clock hour and minute/);
});

test("same-worker retries respect an active lease and future offset times do not dispatch", () => {
  const leases = new Map<string, TickLease>();
  let calls = 0;
  const run = () => { calls++; return { ok: true, detail: "queued" }; };
  const first = tickSchedules([job], now, "worker", leases, run);
  assert.equal(calls, 1);
  assert.equal(first.results[0]?.status, "ran");
  assert.equal(first.jobs[0]?.nextRunAt, "2026-04-02T12:00:00.000Z");
  assert.equal(tickSchedules([job], now, "worker", leases, run).results[0]?.status, "skipped");
  assert.equal(tickSchedules([job], "2026-04-01T13:30:01+01:00", "other-worker", leases, run).results[0]?.status, "skipped");
  const future = { ...job, id: "future", nextRunAt: "2026-04-01T10:00:00-04:00" };
  assert.equal(tickSchedules([future], now, "worker", leases, run).results.length, 0);
  assert.equal(calls, 1);
});

test("corrupt timestamps, clock fields and leases cannot trigger dispatch", () => {
  let calls = 0;
  const run = () => { calls++; return { ok: true, detail: "queued" }; };
  for (const invalid of [{ ...job, nextRunAt: "invalid" }, { ...job, clockHour: 24 }]) {
    const result = tickSchedules([invalid], now, "worker", new Map(), run);
    assert.equal(result.jobs[0]?.enabled, false);
    assert.equal(result.results[0]?.status, "failed");
  }
  assert.equal(tickSchedules([job], "invalid", "worker", new Map(), run).results[0]?.status, "failed");
  const leases = new Map<string, TickLease>([["owner:job", { workerId: "worker", until: "invalid" }]]);
  assert.equal(tickSchedules([job], now, "worker", leases, run).results[0]?.status, "skipped");
  assert.equal(calls, 0);
});
