import { useState, type FormEvent } from "react";
import type { ScheduleJob } from "@/lib/mind/fleet";
import type { ReminderScheduleEdit } from "@/lib/mind/fleet";
import { scheduleDateTimeInput, scheduleDateTimeToIso } from "@/lib/mind/schedule-intelligence";

const DAYS = [{ label: "Sun", value: 0 }, { label: "Mon", value: 1 }, { label: "Tue", value: 2 }, { label: "Wed", value: 3 }, { label: "Thu", value: 4 }, { label: "Fri", value: 5 }, { label: "Sat", value: 6 }];
type Recurrence = ReminderScheduleEdit["recurrenceKind"];

function initialRecurrence(job: ScheduleJob): Recurrence {
  if (job.oneTime !== false) return "once";
  if (job.clockMonth != null) return "yearly";
  if (job.clockDayOfMonth != null) return "monthly";
  if ((job.clockWeekdays?.length ?? 0) > 1) return "selected_weekdays";
  if (job.clockWeekday != null) return "weekly";
  if (job.clockHour != null) return "daily";
  return "interval";
}

export function ReminderScheduleEditor({ job, onSave }: {
  job: ScheduleJob;
  onSave: (input: ReminderScheduleEdit) => string | undefined;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(job.name);
  const [reminderText, setReminderText] = useState(job.reminderText ?? "");
  const [timeZone, setTimeZone] = useState(job.timeZone || "UTC");
  const [dueInput, setDueInput] = useState(() => scheduleDateTimeInput(job.nextRunAt, job.timeZone || "UTC"));
  const [recurrence, setRecurrence] = useState<Recurrence>(() => initialRecurrence(job));
  const [days, setDays] = useState<number[]>(job.clockWeekdays ?? (job.clockWeekday == null ? [] : [job.clockWeekday]));
  const [interval, setInterval] = useState(job.intervalMinutes || 30);
  const [notificationMethod, setNotificationMethod] = useState<ReminderScheduleEdit["notificationMethod"]>(job.notificationMethod ?? "in_app");
  const [error, setError] = useState("");

  if (!editing) return <button type="button" className="mt-2 min-h-10 rounded-panel border border-line px-3 text-sm" disabled={!!job.cancelledAt || !!job.archivedAt} onClick={() => { setError(""); setEditing(true); }}>Edit reminder</button>;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const dueAt = scheduleDateTimeToIso(dueInput, timeZone);
    if (!dueAt) { setError("Enter a valid date, time and IANA time zone."); return; }
    if (Date.parse(dueAt) <= Date.now()) { setError("Choose a future date and time."); return; }
    const recurrenceMinutes = recurrence === "once" ? 0
      : recurrence === "daily" || recurrence === "monthly" || recurrence === "yearly" ? 1440
      : recurrence === "weekly" || recurrence === "selected_weekdays" ? 10_080 : interval;
    const result = onSave({
      name, reminderText, dueAt, timeZone, recurrenceMinutes,
      recurrenceDays: recurrence === "selected_weekdays" ? days : [],
      recurrenceKind: recurrence, notificationMethod,
    });
    if (result) { setError(result); return; }
    setEditing(false);
    setError("");
  }

  return <form className="mt-3 grid gap-3 rounded-panel border border-line bg-surface-2 p-3" onSubmit={submit}>
    <h4 className="font-semibold">Edit approved reminder</h4>
    <label className="grid gap-1 text-xs font-semibold text-muted">Reminder title
      <input required maxLength={80} value={name} onChange={event => setName(event.target.value)} className="min-h-11 rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg" />
    </label>
    <label className="grid gap-1 text-xs font-semibold text-muted">Details
      <textarea maxLength={500} rows={2} value={reminderText} onChange={event => setReminderText(event.target.value)} className="min-h-16 rounded-panel border border-line bg-bg px-3 py-2 text-sm font-normal text-fg" />
    </label>
    <label className="grid gap-1 text-xs font-semibold text-muted">Time zone (IANA)
      <input required maxLength={80} value={timeZone} onChange={event => setTimeZone(event.target.value)} className="min-h-11 rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg" />
    </label>
    <label className="grid gap-1 text-xs font-semibold text-muted">Next date and time
      <input required type="datetime-local" value={dueInput} onChange={event => setDueInput(event.target.value)} className="min-h-11 rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg" />
    </label>
    <label className="grid gap-1 text-xs font-semibold text-muted">Repeat
      <select value={recurrence} onChange={event => setRecurrence(event.target.value as Recurrence)} className="min-h-11 rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg">
        <option value="once">Does not repeat</option><option value="interval">Custom interval</option><option value="daily">Every day</option><option value="weekly">Every week</option><option value="selected_weekdays">Selected weekdays</option><option value="monthly">Every month</option><option value="yearly">Every year</option>
      </select>
    </label>
    {recurrence === "interval" ? <label className="grid gap-1 text-xs font-semibold text-muted">Repeat every (minutes)
      <input required type="number" min={5} max={10080} step={1} value={interval} onChange={event => setInterval(Number(event.target.value))} className="min-h-11 rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg" />
    </label> : null}
    {recurrence === "selected_weekdays" ? <fieldset className="rounded-panel border border-line p-2"><legend className="px-1 text-xs font-semibold text-muted">Repeat on</legend><div className="flex flex-wrap gap-3">{DAYS.map(day => <label key={day.value} className="flex items-center gap-1 text-xs"><input type="checkbox" checked={days.includes(day.value)} onChange={event => setDays(current => event.target.checked ? [...new Set([...current, day.value])].sort((a,b) => a-b) : current.filter(value => value !== day.value))} />{day.label}</label>)}</div></fieldset> : null}
    <label className="grid gap-1 text-xs font-semibold text-muted">Notification method
      <select value={notificationMethod} onChange={event => setNotificationMethod(event.target.value as ReminderScheduleEdit["notificationMethod"])} className="min-h-11 rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg">
        <option value="in_app">In-app only</option><option value="push">Push notification</option><option value="email">Email</option><option value="both">Push and email</option>
      </select>
    </label>
    <p className="text-xs text-muted">Editing changes the reminder's future schedule and delivery preference. It does not grant an agent permission to run tools or send messages. Push and email still require their configured delivery services.</p>
    {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
    <div className="flex flex-wrap gap-2">
      <button type="submit" className="min-h-10 rounded-panel bg-accent px-3 text-sm font-semibold text-accent-ink">Save reminder</button>
      <button type="button" className="min-h-10 rounded-panel border border-line px-3 text-sm" onClick={() => { setEditing(false); setError(""); }}>Cancel</button>
    </div>
  </form>;
}
