import { clockZone } from "./schedule-clock.ts";
import { scheduleOccurrences, type ScheduleTiming } from "./schedule-policy.ts";

export type TickJob = {
  id: string;
  ownerId: string;
  enabled: boolean;
  nextRunAt: string;
  intervalMinutes: number;
  timeZone: string;
  clockHour: number | null;
  clockMinute: number | null;
  timing?: ScheduleTiming;
};

export type TickLease = { workerId: string; until: string };

export type TickResult = { id: string; ownerId: string; status: "ran" | "skipped" | "failed"; detail: string };

function advance(job: TickJob, now: string): string {
  return scheduleOccurrences(job, now).nextRunAt;
}

export function tickSchedules(
  jobs: TickJob[],
  now: string,
  workerId: string,
  leases: Map<string, TickLease>,
  run: (job: TickJob) => { ok: boolean; detail: string },
): { jobs: TickJob[]; results: TickResult[] } {
  const results: TickResult[] = [];
  const nowMs = Date.parse(now);
  const next = jobs.map((job) => {
    if (!job.enabled) return job;
    if (!Number.isFinite(nowMs)) {
      results.push({ id: job.id, ownerId: job.ownerId, status: "failed", detail: "The worker clock is invalid. Nothing was dispatched." });
      return job;
    }
    const due = Date.parse(job.nextRunAt);
    if (!Number.isFinite(due)) {
      results.push({ id: job.id, ownerId: job.ownerId, status: "failed", detail: "The schedule has an invalid due time. Nothing was dispatched." });
      return { ...job, enabled: false };
    }
    if (due > nowMs) return job;
    if (job.clockHour != null && !clockZone(job.timeZone).ok) {
      results.push({ id: job.id, ownerId: job.ownerId, status: "failed", detail: "Enter a valid time zone." });
      return { ...job, enabled: false };
    }
    const lease = leases.get(`${job.ownerId}:${job.id}`);
    if (lease && (!Number.isFinite(Date.parse(lease.until)) || Date.parse(lease.until) > nowMs)) {
      results.push({ id: job.id, ownerId: job.ownerId, status: "skipped", detail: "A worker lease is active or unverifiable. This job was not run twice." });
      return job;
    }
    let nextRunAt: string;
    try {
      nextRunAt = advance(job, now);
    } catch {
      results.push({ id: job.id, ownerId: job.ownerId, status: "failed", detail: "The next schedule occurrence is invalid. Nothing was dispatched." });
      return { ...job, enabled: false };
    }
    leases.set(`${job.ownerId}:${job.id}`, { workerId, until: new Date(nowMs + 60_000).toISOString() });
    let outcome: { ok: boolean; detail: string };
    try { outcome = run(job); }
    catch { outcome = { ok: false, detail: "The executor threw after dispatch. Its outcome is unknown; reconcile before another attempt." }; }
    results.push({ id: job.id, ownerId: job.ownerId, status: outcome.ok ? "ran" : "failed", detail: outcome.detail });
    return { ...job, nextRunAt };
  });
  return { jobs: next, results };
}
