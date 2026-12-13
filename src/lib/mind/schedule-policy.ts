import { clockZone, nextClock, nextMonthlyClock, nextWeeklyClock, nextYearlyClock } from "./schedule-clock.ts";

export type ScheduleTiming = "fixed_rate" | "fixed_delay";
export type MissedSchedulePolicy = "latest" | "skip" | "ask" | "all" | "once" | "review" | "catch-up" | "run-once";
export type SchedulePolicyInput = {
  nextRunAt: string;
  intervalMinutes: number;
  timeZone: string;
  clockHour: number | null;
  clockMinute: number | null;
  clockWeekday?: number | null;
  clockWeekdays?: number[] | null;
  clockDayOfMonth?: number | null;
  clockMonth?: number | null;
  timing?: ScheduleTiming;
  missedPolicy?: MissedSchedulePolicy;
};

/** Recovery is bounded per pass; unqueued occurrences remain due for a later pass. */
export const MAX_RECOVERED_OCCURRENCES = 10;

export function scheduleOccurrences(job: SchedulePolicyInput, now: string): {
  occurrences: string[];
  nextRunAt: string;
  missed: number;
  needsReview: boolean;
} {
  const nowMs = Date.parse(now);
  const dueMs = Date.parse(job.nextRunAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(dueMs) || dueMs > nowMs) {
    return { occurrences: [], nextRunAt: job.nextRunAt, missed: 0, needsReview: false };
  }
  const interval = Math.max(5, Math.min(10_080, job.intervalMinutes || 1440)) * 60_000;
  const policy = job.missedPolicy === "review" ? "ask" : job.missedPolicy === "catch-up" ? "all" : job.missedPolicy === "run-once" || job.missedPolicy === "once" ? "latest" : job.missedPolicy ?? "latest";
  const limit = job.missedPolicy === "catch-up" ? 3 : MAX_RECOVERED_OCCURRENCES;
  let due: string[] = [];
  let nextRunAt: string;
  let missed: number;
  if (job.clockHour == null) {
    const count = Math.floor((nowMs - dueMs) / interval) + 1;
    missed = Math.max(0, count - 1);
    const latest = new Date(dueMs + (count - 1) * interval).toISOString();
    due = policy === "all"
      ? Array.from({ length: Math.min(count, limit) }, (_, index) => new Date(dueMs + index * interval).toISOString())
      : [latest];
    nextRunAt = job.timing === "fixed_delay" && !(policy === "all" && count > due.length)
      ? new Date(nowMs + interval).toISOString()
      : new Date(dueMs + (policy === "all" ? due.length : count) * interval).toISOString();
  } else {
    // Calendar occurrences must be calculated in their time zone, not by adding 24h.
    const zone = clockZone(job.timeZone);
    if (!zone.ok) return { occurrences: [], nextRunAt: job.nextRunAt, missed: 0, needsReview: false };
    let cursor = job.nextRunAt;
    let count = 0;
    let latest = cursor;
    // Bound work on corrupt or years-old imports. The remainder stays pending.
    while (Date.parse(cursor) <= nowMs && count < 366) {
      latest = cursor;
      if (due.length < limit) due.push(cursor);
      count++;
      const weekdays = job.clockWeekdays?.length ? job.clockWeekdays : job.clockWeekday == null ? null : [job.clockWeekday];
      cursor = job.clockMonth != null
        ? nextYearlyClock(cursor, zone.zone, job.clockMonth, job.clockDayOfMonth ?? 1, job.clockHour, job.clockMinute ?? 0).at
        : job.clockDayOfMonth != null
          ? nextMonthlyClock(cursor, zone.zone, job.clockDayOfMonth, job.clockHour, job.clockMinute ?? 0).at
          : weekdays
            ? nextWeeklyClock(cursor, zone.zone, weekdays, job.clockHour, job.clockMinute ?? 0).at
            : nextClock(cursor, zone.zone, job.clockHour, job.clockMinute ?? 0, cursor).at;
    }
    missed = Math.max(0, count - 1);
    if (policy !== "all") due = [latest];
    const weekdays = job.clockWeekdays?.length ? job.clockWeekdays : job.clockWeekday == null ? null : [job.clockWeekday];
    const advance = (from: string, previous?: string) => job.clockMonth != null
      ? nextYearlyClock(from, zone.zone, job.clockMonth, job.clockDayOfMonth ?? 1, job.clockHour!, job.clockMinute ?? 0).at
      : job.clockDayOfMonth != null
        ? nextMonthlyClock(from, zone.zone, job.clockDayOfMonth, job.clockHour!, job.clockMinute ?? 0).at
        : weekdays
          ? nextWeeklyClock(from, zone.zone, weekdays, job.clockHour!, job.clockMinute ?? 0).at
          : nextClock(from, zone.zone, job.clockHour!, job.clockMinute ?? 0, previous).at;
    nextRunAt = policy === "all"
      ? advance(due[due.length - 1]!, due[due.length - 1])
      : Date.parse(cursor) <= nowMs ? advance(now) : cursor;
  }
  const isLate = nowMs - dueMs > 60_000;
  if (policy === "ask" && isLate) return { occurrences: [], nextRunAt: job.nextRunAt, missed: Math.max(1, missed), needsReview: true };
  if (policy === "skip" && isLate) return { occurrences: [], nextRunAt, missed: Math.max(1, missed), needsReview: false };
  return { occurrences: due, nextRunAt, missed, needsReview: false };
}
