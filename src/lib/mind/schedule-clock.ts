function clockFormat(timeZone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hourCycle: "h23", hour: "2-digit", minute: "2-digit",
  });
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function clockParts(at: string, timeZone: string): { hour: number; minute: number; weekday: number } {
  const resolved = clockZone(timeZone);
  if (!resolved.ok) throw new Error(resolved.error);
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) throw new Error("The schedule has an invalid due time. Nothing was queued.");
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: resolved.zone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const weekday = WEEKDAYS[values.weekday ?? ""];
  const hour = Number(values.hour), minute = Number(values.minute);
  if (weekday === undefined || !Number.isInteger(hour) || !Number.isInteger(minute)) throw new Error("The schedule time could not be read in its time zone.");
  return { hour, minute, weekday };
}

export function zoneIsValid(timeZone: string): boolean {
  try { clockFormat(timeZone); return true; } catch { return false; }
}

/** An empty zone is the explicit UTC default. A named invalid zone is a refusal, not UTC. */
export function clockZone(timeZone: string | null | undefined): { ok: true; zone: string } | { ok: false; error: string } {
  const zone = (timeZone ?? "").trim();
  if (!zone) return { ok: true, zone: "UTC" };
  if (!zoneIsValid(zone)) return { ok: false, error: "Enter a valid time zone." };
  return { ok: true, zone };
}

/** Select a future whole minute, skipping a local date whose occurrence already ran. */
export function nextClock(nowIso: string, timeZone: string, hour: number, minute: number, previousOccurrence?: string): { at: string; zone: string } {
  const resolved = clockZone(timeZone);
  if (!resolved.ok) throw new Error(resolved.error);
  const zone = resolved.zone;
  const format = clockFormat(zone);
  const start = Date.parse(nowIso);
  const previous = Date.parse(previousOccurrence ?? "");
  if (!Number.isFinite(start) || (previousOccurrence !== undefined && !Number.isFinite(previous))) {
    throw new Error("The schedule has an invalid due time. Nothing was queued.");
  }
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw new Error("Enter a valid clock hour and minute.");
  }
  const origin = Math.floor(start / 60_000) * 60_000;
  const previousDay = Number.isFinite(previous) ? format.format(previous).split(",")[0] : undefined;
  const desired = String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0");
  for (let step = 1; step <= 72 * 60; step += 1) {
    const candidate = new Date(origin + step * 60_000);
    const [day, time] = format.format(candidate).split(", ");
    if (day !== previousDay && time === desired) return { at: candidate.toISOString(), zone };
  }
  throw new Error("No valid occurrence for the selected time.");
}


/** Select the next matching local weekday and wall-clock time, preserving the zone across DST. */
export function nextWeeklyClock(nowIso: string, timeZone: string, weekday: number | readonly number[], hour: number, minute: number): { at: string; zone: string } {
  const resolved = clockZone(timeZone);
  if (!resolved.ok) throw new Error(resolved.error);
  const weekdays = typeof weekday === "number" ? [weekday] : [...weekday];
  if (!weekdays.length || weekdays.length > 7 || weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6)
    || new Set(weekdays).size !== weekdays.length || !Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw new Error("Enter valid weekly schedule days and time.");
  }
  const selectedDays = new Set(weekdays);
  const start = Date.parse(nowIso);
  if (!Number.isFinite(start)) throw new Error("The schedule has an invalid due time. Nothing was queued.");
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: resolved.zone, year: "numeric", month: "2-digit", day: "2-digit",
    weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const partsAt = (value: Date) => Object.fromEntries(format.formatToParts(value).map(part => [part.type, part.value]));
  const dateKey = (parts: Record<string, string>) => `${parts.year}-${parts.month}-${parts.day}`;
  const previousDate = dateKey(partsAt(new Date(start)));
  const desired = String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0");
  const origin = Math.floor(start / 60_000) * 60_000;
  for (let step = 1; step <= 8 * 24 * 60; step += 1) {
    const candidate = new Date(origin + step * 60_000);
    const parts = partsAt(candidate);
    // The fall-back transition can contain the same wall-clock minute twice.
    // A weekly occurrence is once per local calendar date, not once per offset.
    if (dateKey(parts) !== previousDate && selectedDays.has(WEEKDAYS[parts.weekday ?? ""] ?? -1) && parts.hour + ":" + parts.minute === desired) {
      return { at: candidate.toISOString(), zone: resolved.zone };
    }
  }
  throw new Error("No valid weekly occurrence for the selected time.");
}


function localDateParts(date: Date, timeZone: string): { year: number; month: number; day: number } {
  const parts = clockFormat(timeZone).formatToParts(date);
  const get = (name: string) => Number(parts.find(part => part.type === name)?.value ?? 0);
  return { year: get("year"), month: get("month"), day: get("day") };
}

export function clockDateParts(at: string, timeZone: string): { year: number; month: number; day: number } {
  const resolved = clockZone(timeZone);
  if (!resolved.ok) throw new Error(resolved.error);
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) throw new Error("The schedule has an invalid due time. Nothing was queued.");
  return localDateParts(date, resolved.zone);
}

export function localClockInstant(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): string | null {
  const resolved = clockZone(timeZone);
  if (!resolved.ok) return null;
  if (![year, month, day, hour, minute].every(Number.isInteger) || month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  const target = Date.UTC(year, month - 1, day, hour, minute);
  const normalized = new Date(target);
  if (normalized.getUTCFullYear() !== year || normalized.getUTCMonth() + 1 !== month || normalized.getUTCDate() !== day) return null;
  let guess = target;
  for (let index = 0; index < 4; index += 1) {
    const parts = clockFormat(resolved.zone).formatToParts(new Date(guess));
    const get = (name: string) => Number(parts.find(part => part.type === name)?.value ?? 0);
    const represented = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
    const correction = target - represented;
    if (!correction) break;
    guess += correction;
  }
  const finalDate = new Date(guess);
  const finalParts = localDateParts(finalDate, resolved.zone);
  const finalTime = clockFormat(resolved.zone).formatToParts(finalDate);
  const get = (name: string) => Number(finalTime.find(part => part.type === name)?.value ?? 0);
  if (finalParts.year !== year || finalParts.month !== month || finalParts.day !== day || get("hour") !== hour || get("minute") !== minute) return null;
  return finalDate.toISOString();
}

function monthLength(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function nextMonthlyClock(nowIso: string, timeZone: string, dayOfMonth: number, hour: number, minute: number): { at: string; zone: string } {
  const resolved = clockZone(timeZone);
  if (!resolved.ok) throw new Error(resolved.error);
  if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31 || !Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) throw new Error("Enter a valid monthly schedule day and time.");
  const start = Date.parse(nowIso);
  if (!Number.isFinite(start)) throw new Error("The schedule has an invalid due time. Nothing was queued.");
  const local = localDateParts(new Date(start), resolved.zone);
  for (let offset = 0; offset <= 14; offset += 1) {
    const absolute = local.year * 12 + local.month - 1 + offset;
    const year = Math.floor(absolute / 12), month = absolute % 12 + 1;
    const day = Math.min(dayOfMonth, monthLength(year, month));
    const candidate = localClockInstant(year, month, day, hour, minute, resolved.zone);
    if (candidate && Date.parse(candidate) > start) return { at: candidate, zone: resolved.zone };
  }
  throw new Error("No valid monthly occurrence for the selected time.");
}

export function nextYearlyClock(nowIso: string, timeZone: string, month: number, dayOfMonth: number, hour: number, minute: number): { at: string; zone: string } {
  const resolved = clockZone(timeZone);
  if (!resolved.ok) throw new Error(resolved.error);
  if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31 || !Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) throw new Error("Enter a valid yearly schedule date and time.");
  const start = Date.parse(nowIso);
  if (!Number.isFinite(start)) throw new Error("The schedule has an invalid due time. Nothing was queued.");
  const local = localDateParts(new Date(start), resolved.zone);
  for (let year = local.year; year <= local.year + 12; year += 1) {
    const day = Math.min(dayOfMonth, monthLength(year, month));
    const candidate = localClockInstant(year, month, day, hour, minute, resolved.zone);
    if (candidate && Date.parse(candidate) > start) return { at: candidate, zone: resolved.zone };
  }
  throw new Error("No valid yearly occurrence for the selected time.");
}
