import { useEffect, useMemo, useState } from "react";
import type { ScheduleJob } from "@/lib/mind/fleet";
import type { ScheduleSuggestion } from "@/lib/mind/types";
import { groupScheduleCalendarItems, scheduleCalendarDayKey, scheduleCalendarDays, scheduleRecurrenceLabel, shiftScheduleCalendarAnchor, type ScheduleCalendarItem, type ScheduleCalendarView } from "@/lib/mind/schedule-calendar";
function dayLabel(key: string, options: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" }): string {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, day!, 12)).toLocaleDateString(undefined, { ...options, timeZone: "UTC" });
}
function timeLabel(value: string, timeZone: string): string {
  try { return new Date(value).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", timeZone }); }
  catch { return new Date(value).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }); }
}
function buildItems(schedules: readonly ScheduleJob[], suggestions: readonly ScheduleSuggestion[]): ScheduleCalendarItem[] {
  const scheduleItems = schedules.map(job => ({
    id: job.id, kind: "schedule" as const, title: job.name, at: job.nextRunAt,
    status: (job.archivedAt ? "Archived" : job.cancelledAt ? "Cancelled" : job.enabled ? "Active" : "Paused")
      + (job.kind === "reminder" ? (scheduleRecurrenceLabel(job) ? " · " + scheduleRecurrenceLabel(job) : "") : ""),
    detail: job.kind === "reminder" ? (job.reminderText || job.name) + " · " + (job.timeZone || "UTC") : (job.agentId ?? undefined),
  }));
  const draftItems = suggestions.filter(item => item.status === "pending" && item.dueAt).map(item => ({
    id: item.id, kind: "suggestion" as const, title: item.title, at: item.dueAt!,
    status: "Draft · needs approval", detail: item.description,
  }));
  return [...scheduleItems, ...draftItems].filter(item => Number.isFinite(Date.parse(item.at)));
}
export function ScheduleCalendar({ schedules, suggestions, timeZone }: { schedules: readonly ScheduleJob[]; suggestions: readonly ScheduleSuggestion[]; timeZone: string }) {
  const [view, setView] = useState<ScheduleCalendarView>("agenda");
  const [anchorKey, setAnchorKey] = useState(() => scheduleCalendarDayKey(new Date(), timeZone));
  useEffect(() => setAnchorKey(scheduleCalendarDayKey(new Date(), timeZone)), [timeZone]);
  const days = useMemo(() => scheduleCalendarDays(anchorKey, view), [anchorKey, view]);
  const items = useMemo(() => buildItems(schedules, suggestions), [schedules, suggestions]);
  const grouped = useMemo(() => groupScheduleCalendarItems(items, timeZone), [items, timeZone]);
  const shift = (direction: number) => setAnchorKey(current => shiftScheduleCalendarAnchor(current, view, direction));
  const title = view === "month" ? dayLabel(anchorKey, { month: "long", year: "numeric" })
    : view === "week" ? dayLabel(days[0]?.key ?? anchorKey) + " – " + dayLabel(days[6]?.key ?? anchorKey)
    : view === "day" ? dayLabel(anchorKey, { weekday: "long", month: "long", day: "numeric", year: "numeric" })
    : "30-day agenda from " + dayLabel(anchorKey);
  const renderItem = (item: ScheduleCalendarItem) => <div key={item.kind + ":" + item.id} className={`rounded-lg border px-2 py-1 ${item.kind === "suggestion" ? "border-dashed border-accent/60" : "border-line"}`}>
    <p className="truncate text-xs font-semibold">{item.title}</p><p className="text-[11px] text-muted">{timeLabel(item.at, timeZone)} · {item.status}</p>
    {item.detail ? <p className="line-clamp-2 text-[11px] text-muted">{item.detail}</p> : null}
  </div>;
  return <section className="mt-4 rounded-panel border border-line p-3" aria-labelledby="schedule-calendar-title">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h3 id="schedule-calendar-title" className="font-semibold">Schedule calendar</h3><p className="text-xs text-muted">Next occurrence per schedule · draft suggestions are unapproved.</p></div>
      <div className="flex flex-wrap gap-1" aria-label="Calendar view">
        {(["agenda", "day", "week", "month"] as const).map(option => <button key={option} type="button" aria-pressed={view === option} className={`min-h-10 rounded-lg border px-3 text-xs capitalize ${view === option ? "border-accent bg-accent text-accent-ink" : "border-line"}`} onClick={() => setView(option)}>{option}</button>)}
      </div>
    </div>
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
      <h4 className="font-semibold">{title}</h4><div className="flex gap-1">
        <button type="button" className="min-h-10 rounded-lg border border-line px-3 text-sm" onClick={() => setAnchorKey(scheduleCalendarDayKey(new Date(), timeZone))}>Today</button>
        <button type="button" aria-label="Previous calendar period" className="min-h-10 rounded-lg border border-line px-3 text-sm" onClick={() => shift(-1)}>Previous</button>
        <button type="button" aria-label="Next calendar period" className="min-h-10 rounded-lg border border-line px-3 text-sm" onClick={() => shift(1)}>Next</button>
      </div>
    </div>
    {view === "agenda" ? <div className="mt-3 space-y-3">
      {days.filter(day => (grouped[day.key]?.length ?? 0) > 0).map(day => <div key={day.key}>
        <h5 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{dayLabel(day.key)}</h5>
        <div className="grid gap-2 sm:grid-cols-2">{(grouped[day.key] ?? []).map(renderItem)}</div>
      </div>)}
      {!days.some(day => (grouped[day.key]?.length ?? 0) > 0) ? <p className="rounded-panel border border-dashed border-line p-4 text-sm text-muted">No scheduled occurrences or dated draft suggestions in this 30-day window.</p> : null}
    </div> : view === "day" ? <div className="mt-3 space-y-2">
      {(grouped[anchorKey] ?? []).map(renderItem)}
      {!grouped[anchorKey]?.length ? <p className="rounded-panel border border-dashed border-line p-4 text-sm text-muted">Nothing scheduled for this day.</p> : null}
    </div> : <div className={`mt-3 grid grid-cols-7 gap-1 ${view === "month" ? "" : "min-h-48"}`}>
      {view === "month" ? ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(label => <p key={label} className="px-1 py-2 text-center text-[11px] font-semibold text-muted">{label}</p>) : null}
      {days.map(day => { const rows = grouped[day.key] ?? []; return <button key={day.key} type="button" onClick={() => { setAnchorKey(day.key); setView("day"); }} className={`min-w-0 rounded-lg border p-1 text-left ${view === "month" ? "min-h-24" : "min-h-40"} ${day.key === anchorKey ? "border-accent" : "border-line"} ${view === "month" && !day.inMonth ? "opacity-50" : ""}`}>
        <span className="text-xs font-semibold">{day.day}</span><div className="mt-1 space-y-1">{rows.slice(0, view === "month" ? 2 : 4).map(renderItem)}</div>
        {rows.length > (view === "month" ? 2 : 4) ? <span className="mt-1 block text-[10px] text-muted">+{rows.length - (view === "month" ? 2 : 4)} more</span> : null}
      </button>; })}
    </div>}
  </section>;
}
