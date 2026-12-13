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
