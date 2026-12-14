function clockFormat(timeZone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hourCycle: "h23", hour: "2-digit", minute: "2-digit",
  });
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
