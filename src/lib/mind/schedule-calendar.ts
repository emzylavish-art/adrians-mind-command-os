export type ScheduleCalendarView = "agenda" | "day" | "week" | "month";
export type ScheduleCalendarDay = { key: string; year: number; month: number; day: number; inMonth: boolean };
export type ScheduleCalendarItem = { id: string; kind: "schedule" | "suggestion"; title: string; at: string; status: string; detail?: string };
export type ScheduleRecurrence = { oneTime?: boolean; clockWeekday?: number | null; clockWeekdays?: number[] | null; clockHour?: number | null; clockDayOfMonth?: number | null; clockMonth?: number | null; intervalMinutes: number };
export function scheduleRecurrenceLabel(job: ScheduleRecurrence): string | undefined {
  if (job.oneTime === true) return undefined;
  const weekdays = [...new Set((job.clockWeekdays ?? []).filter(day => Number.isInteger(day) && day >= 0 && day <= 6))].sort((a, b) => a - b);
  const labels = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  if (weekdays.length > 1) return "Repeats on " + weekdays.map(day => labels[day]).join(", ");
  if (weekdays.length === 1) return "Repeats weekly on " + labels[weekdays[0]!];
  if (job.clockWeekday != null) return "Repeats weekly on " + labels[job.clockWeekday];
  if (job.clockMonth != null && job.clockDayOfMonth != null) return "Repeats yearly on " + job.clockMonth + "/" + job.clockDayOfMonth;
  if (job.clockDayOfMonth != null) return "Repeats monthly on day " + job.clockDayOfMonth;
  if (job.clockHour != null) return "Repeats daily";
  const minutes = Math.max(0, Math.trunc(job.intervalMinutes));
  if (minutes === 60) return "Repeats hourly";
  if (minutes > 0 && minutes % 60 === 0 && minutes < 1440) return "Repeats every " + minutes / 60 + " hours";
  if (minutes === 1440) return "Repeats daily";
  if (minutes > 1440 && minutes % 1440 === 0) return "Repeats every " + minutes / 1440 + " days";
  return minutes > 0 ? "Repeats every " + minutes + " minutes" : "Repeats on its configured interval";
}
function parts(key: string): { year: number; month: number; day: number } | null {
  const match = /^(\\d{4})-(\\d{2})-(\\d{2})$/.exec(key);
  if (!match) return null;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day ? { year, month, day } : null;
}
function keyOf(year: number, month: number, day: number): string {
  const date = new Date(Date.UTC(year, month - 1, day));
  return [date.getUTCFullYear(), String(date.getUTCMonth() + 1).padStart(2, "0"), String(date.getUTCDate()).padStart(2, "0")].join("-");
}
function addDays(key: string, amount: number): string {
  const value = parts(key); if (!value) return key;
  const date = new Date(Date.UTC(value.year, value.month - 1, value.day + amount));
  return keyOf(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}
export function scheduleCalendarDayKey(value: string | Date, timeZone: string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  try {
    const fields = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
    const part = (type: Intl.DateTimeFormatPartTypes) => fields.find(field => field.type === type)?.value ?? "";
    return part("year") + "-" + part("month") + "-" + part("day");
  } catch { return ""; }
}
export function scheduleCalendarDays(anchorKey: string, view: ScheduleCalendarView): ScheduleCalendarDay[] {
  const anchor = parts(anchorKey); if (!anchor) return [];
  if (view === "day") return [{ key: anchorKey, ...anchor, inMonth: true }];
  if (view === "agenda") return Array.from({ length: 30 }, (_, index) => { const key = addDays(anchorKey, index); return { key, ...parts(key)!, inMonth: true }; });
  if (view === "week") {
    const weekday = new Date(Date.UTC(anchor.year, anchor.month - 1, anchor.day)).getUTCDay();
    const first = addDays(anchorKey, -((weekday + 6) % 7));
    return Array.from({ length: 7 }, (_, index) => { const key = addDays(first, index); return { key, ...parts(key)!, inMonth: true }; });
  }
  const firstOfMonth = keyOf(anchor.year, anchor.month, 1);
  const weekday = new Date(Date.UTC(anchor.year, anchor.month - 1, 1)).getUTCDay();
  const first = addDays(firstOfMonth, -((weekday + 6) % 7));
  return Array.from({ length: 42 }, (_, index) => { const key = addDays(first, index); const value = parts(key)!; return { key, ...value, inMonth: value.month === anchor.month }; });
}
export function shiftScheduleCalendarAnchor(anchorKey: string, view: ScheduleCalendarView, direction: number): string {
  const anchor = parts(anchorKey); if (!anchor || !Number.isFinite(direction)) return anchorKey;
  const step = Math.trunc(direction);
  if (view === "month") {
    const first = new Date(Date.UTC(anchor.year, anchor.month - 1 + step, 1));
    const year = first.getUTCFullYear(), month = first.getUTCMonth() + 1;
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return keyOf(year, month, Math.min(anchor.day, lastDay));
  }
  return addDays(anchorKey, view === "week" ? step * 7 : view === "agenda" ? step * 30 : step);
}
export function groupScheduleCalendarItems(items: readonly ScheduleCalendarItem[], timeZone: string): Record<string, ScheduleCalendarItem[]> {
  const grouped: Record<string, ScheduleCalendarItem[]> = {};
  for (const item of items) {
    if (!Number.isFinite(Date.parse(item.at))) continue;
    const key = scheduleCalendarDayKey(item.at, timeZone);
    if (!key) continue;
    (grouped[key] ??= []).push(item);
  }
  for (const rows of Object.values(grouped)) rows.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.title.localeCompare(b.title));
  return grouped;
}
