import { useEffect, useState } from "react";
import type { Workspace, ScheduleDiscoveryScope } from "@/lib/mind/types";
import { addReminderSchedule } from "@/lib/mind/fleet";
import { conversationSharePath } from "@/lib/mind/conversation-actions";
import {
  normalizeScheduleDiscovery, refreshScheduleDiscovery, renewScheduleModelReview, scheduleDateTimeInput, scheduleDateTimeToIso,
  setScheduleSuggestionStatus, updateScheduleDiscoverySettings,
} from "@/lib/mind/schedule-intelligence";

const WEEKDAY_OPTIONS = [{ label: "Sun", value: 0 }, { label: "Mon", value: 1 }, { label: "Tue", value: 2 }, { label: "Wed", value: 3 }, { label: "Thu", value: 4 }, { label: "Fri", value: 5 }, { label: "Sat", value: 6 }];

export function ScheduleDiscoveryPanel({ ws, setWs, activeChatId, onAskAdrian }: {
  ws: Workspace; setWs: (updater: (prev: Workspace) => Workspace) => void; activeChatId?: string | null; onAskAdrian?: (prompt: string) => void;
}) {
  const state = normalizeScheduleDiscovery(ws.scheduleDiscovery);
  const activeChat = activeChatId ? ws.chats.find(chat => chat.id === activeChatId && !chat.temporary) : undefined;
  useEffect(() => {
    const nextChatId = activeChat?.id ?? null;
    if (state.settings.scope !== "current_only" || state.settings.currentChatId === nextChatId) return;
    setWs(previous => {
      const latest = normalizeScheduleDiscovery(previous.scheduleDiscovery);
      if (latest.settings.scope !== "current_only" || latest.settings.currentChatId === nextChatId) return previous;
      return refreshScheduleDiscovery(
        updateScheduleDiscoverySettings(previous, { currentChatId: nextChatId }),
        new Date().toISOString(),
        true,
      );
    });
  }, [activeChat?.id, setWs, state.settings.currentChatId, state.settings.scope]);

  const [edits, setEdits] = useState<Record<string, string>>({});
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [descriptions, setDescriptions] = useState<Record<string, string>>({});
  const [timeZones, setTimeZones] = useState<Record<string, string>>({});
  const [recurrences, setRecurrences] = useState<Record<string, number>>({});
  const [selectedWeekdays, setSelectedWeekdays] = useState<Record<string, number[]>>({});
  const [customIntervals, setCustomIntervals] = useState<Record<string, number>>({});
  const [notificationMethods, setNotificationMethods] = useState<Record<string, "in_app" | "push" | "email" | "both">>({});
  const [error, setError] = useState("");
  const pending = state.suggestions.filter(item => item.status === "pending");
  const selectable = ws.chats.filter(chat => !chat.temporary).sort((a,b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  const projectSelectable = [...ws.projects].sort((a,b) => a.name.localeCompare(b.name));
  const chooseProject = (id: string, checked: boolean) => {
    const current = state.settings.selectedProjectIds;
    const next = checked ? [...new Set([...current, id])] : current.filter(value => value !== id);
    setWs(prev => refreshScheduleDiscovery(updateScheduleDiscoverySettings(prev, { selectedProjectIds: next }), new Date().toISOString(), true));
  };
  const chooseChat = (id: string, checked: boolean) => {
    const field = state.settings.scope === "exclude_selected" ? "excludedChatIds" : "selectedChatIds";
    const current = field === "selectedChatIds" ? state.settings.selectedChatIds : state.settings.excludedChatIds;
    const next = checked ? [...new Set([...current, id])] : current.filter(value => value !== id);
    setWs(prev => refreshScheduleDiscovery(updateScheduleDiscoverySettings(prev, field === "selectedChatIds" ? { selectedChatIds: next } : { excludedChatIds: next }), new Date().toISOString(), true));
  };
  const approve = (suggestionId: string) => {
    const suggestion = state.suggestions.find(item => item.id === suggestionId);
    if (!suggestion) return;
    const timeZone = (timeZones[suggestionId] ?? suggestion.timeZone).trim();
    const value = edits[suggestionId] ?? scheduleDateTimeInput(suggestion.dueAt, timeZone);
    const dueAt = scheduleDateTimeToIso(value, timeZone);
    if (!dueAt) { setError("Enter a valid IANA time zone and date/time before approving this reminder."); return; }
    if (Date.parse(dueAt) <= Date.now()) { setError("Choose a future date and time before approving this reminder."); return; }
    const recurrenceChoice = recurrences[suggestionId] ?? 0;
    const recurrenceMinutes = recurrenceChoice === 10081 ? 10_080 : recurrenceChoice === 10082 ? customIntervals[suggestionId] ?? 30
      : recurrenceChoice === 10083 || recurrenceChoice === 10084 ? 1440 : recurrenceChoice;
    const recurrenceDays = recurrenceChoice === 10081 ? selectedWeekdays[suggestionId] ?? [] : [];
    const recurrenceKind = recurrenceChoice === 10081 ? "selected_weekdays" as const
      : recurrenceChoice === 10082 ? "interval" as const
      : recurrenceChoice === 10083 ? "monthly" as const
      : recurrenceChoice === 10084 ? "yearly" as const
      : recurrenceChoice === 0 ? "once" as const
      : recurrenceChoice === 1440 ? "daily" as const
      : recurrenceChoice === 10080 ? "weekly" as const : "interval" as const;
    if (recurrenceChoice === 10081 && !recurrenceDays.length) { setError("Select at least one weekday for this reminder."); return; }
    const now = new Date().toISOString();
    const title = (titles[suggestionId] ?? suggestion.title).trim();
    if (!title) { setError("Give this reminder a title before approving it."); return; }
    setWs(previous => {
      const created = addReminderSchedule(previous, title, dueAt, timeZone, descriptions[suggestionId] ?? suggestion.description, suggestion.id, now, recurrenceMinutes, recurrenceDays, recurrenceKind, notificationMethods[suggestionId] ?? "in_app");
      if (!created.ok) { setError(created.error); return previous; }
      setError("");
      return setScheduleSuggestionStatus(created.ws, suggestionId, "approved", now, created.job.id);
    });
  };
  return (
    <section className="mt-4 rounded-panel border border-line bg-surface p-3" aria-labelledby="schedule-discovery-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 id="schedule-discovery-title" className="font-semibold">Conversation discovery</h3>
          <p className="mt-1 max-w-2xl text-xs text-muted">Find possible commitments across the conversations you authorise. Suggestions require your approval; nothing is scheduled automatically.</p>
          <p className="mt-1 max-w-2xl text-xs text-muted">Hosted reminders are checked by the hourly worker, with 1–15 minutes of scheduler jitter. Delivery may occur after the selected time; exact-minute delivery is not guaranteed.</p>
        </div>
        <button type="button" className="min-h-10 rounded-panel border border-line px-3 text-sm" disabled={state.settings.scope === "disabled"} onClick={() => setWs(prev => refreshScheduleDiscovery(prev, new Date().toISOString(), true))}>Review now</button>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-xs font-semibold text-muted">Conversation scan scope
          <select aria-label="Conversation scan scope" value={state.settings.scope} className="min-h-11 rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg" onChange={event => setWs(prev => refreshScheduleDiscovery(updateScheduleDiscoverySettings(prev, { scope: event.target.value as ScheduleDiscoveryScope, ...(event.target.value === "current_only" ? { currentChatId: activeChat?.id ?? null } : {}) }), new Date().toISOString(), true))}>
            <option value="disabled">Disabled (default)</option>
            <option value="current_only">Current conversation</option>
            <option value="all_non_archived">All non-archived conversations</option>
            <option value="all">All conversations, including archived</option>
            <option value="selected">Selected conversations and projects</option>
            <option value="exclude_selected">All non-archived except selected</option>
          </select>
        </label>
        <label className="grid gap-1 text-xs font-semibold text-muted">Model-assisted review interval
          <select aria-label="Model-assisted review interval" disabled={!state.settings.modelAssisted} value={state.settings.reviewIntervalMinutes} className="min-h-11 rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg disabled:opacity-60" onChange={event => setWs(prev => updateScheduleDiscoverySettings(prev, { reviewIntervalMinutes: Number(event.target.value) }))}>
            <option value="60">Every hour</option><option value="180">Every 3 hours</option><option value="360">Every 6 hours</option><option value="720">Every 12 hours</option><option value="1440">Daily</option>
          </select>
          <span className="text-xs font-normal text-muted">Enable model-assisted semantic review below to use this interval. Failed or unavailable reviews observe a 15-minute minimum cooldown; the next retry waits for the next hourly worker pass.</span>
        </label>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
        <span>Schedule timezone: {state.settings.timeZone}</span>{state.settings.scope === "current_only" ? <span>Current conversation: {activeChat?.title ?? "No active conversation selected; scanning is paused."}</span> : null}
        <button type="button" className="min-h-8 rounded border border-line px-2" onClick={() => setWs(prev => refreshScheduleDiscovery(updateScheduleDiscoverySettings(prev, { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" }), new Date().toISOString(), true))}>Use device timezone</button>
      </div>
      <label className="mt-3 flex items-start gap-2 text-sm">
        <input type="checkbox" checked={state.settings.modelAssisted} disabled={state.settings.scope === "disabled"} onChange={event => setWs(prev => refreshScheduleDiscovery(updateScheduleDiscoverySettings(prev, { modelAssisted: event.target.checked }), new Date().toISOString(), true))} />
        <span><strong>Enable model-assisted semantic review</strong><span className="mt-1 block text-xs text-muted">A model can group related commitments across conversations. Suggestions remain unapproved until you approve them.</span></span>
      </label>
      {state.settings.expiresAt ? <p role="status" className="mt-2 text-xs text-muted">
        Review window {Date.parse(state.settings.expiresAt) <= Date.now() ? "expired" : "ends"} {new Date(state.settings.expiresAt).toLocaleString()}.
        {Date.parse(state.settings.expiresAt) <= Date.now() ? <>
          <span> Model-assisted reviews are stopped. Existing summaries and suggestions are retained; deterministic indexing continues under the selected scope.</span>
          {state.settings.modelAssisted && state.settings.scope !== "disabled" ? <button type="button" className="ml-2 min-h-9 rounded border border-line px-2 font-medium" onClick={() => setWs(prev => renewScheduleModelReview(prev, new Date().toISOString()))}>Renew model review for 7 days</button> : null}
        </> : null}
      </p> : null}
      {state.settings.modelAssisted ? <>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={state.settings.localOnly} onChange={event => setWs(prev => updateScheduleDiscoverySettings(prev, { localOnly: event.target.checked, ...(event.target.checked ? { modelProvider: "ollama" as const } : {}) }))} />
            <span><strong>Local-only processing</strong><span className="mt-1 block text-xs text-muted">Default. Keep conversation excerpts on this worker and use its loopback Ollama runner.</span></span>
          </label>
          <label className="grid gap-1 text-xs font-semibold text-muted">Model provider
            <select aria-label="Scheduler model provider" disabled={state.settings.localOnly} value={state.settings.modelProvider} className="min-h-11 rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg" onChange={event => setWs(prev => updateScheduleDiscoverySettings(prev, { modelProvider: event.target.value as "ollama" | "openrouter", localOnly: false }))}>
              <option value="ollama">Local Ollama</option><option value="openrouter">OpenRouter · free models only</option>
            </select>
          </label>
          <label className="grid gap-1 text-xs font-semibold text-muted">Primary model ID
            <input aria-label="Scheduler primary model" value={state.settings.modelId} maxLength={200} placeholder={state.settings.modelProvider === "ollama" ? "Use OLLAMA_MODEL when blank" : "nvidia/nemotron-3.5-lightning:free"} className="min-h-11 rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg" onChange={event => setWs(prev => updateScheduleDiscoverySettings(prev, { modelId: event.target.value }))} />
          </label>
          <label className="grid gap-1 text-xs font-semibold text-muted">Fallback model IDs (comma-separated, max 3)
            <input aria-label="Scheduler fallback models" value={state.settings.fallbackModels.join(", ")} maxLength={600} placeholder="Use configured worker fallbacks when blank" className="min-h-11 rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg" onChange={event => setWs(prev => updateScheduleDiscoverySettings(prev, { fallbackModels: event.target.value.split(",").map(value => value.trim()).filter(Boolean).slice(0, 3) }))} />
          </label>
        </div>
        <p className="mt-2 text-xs text-muted">{state.settings.localOnly || state.settings.modelProvider === "ollama" ? "Private excerpts stay on the worker and are sent only to its loopback Ollama service." : "Privacy notice: selected conversation excerpts will be sent to OpenRouter. Only model IDs ending in :free are permitted; a configured OPENROUTER_API_KEY is required."}</p>
        <p className="mt-2 text-xs text-muted">Model status: {state.modelStatus ?? "idle"}{state.modelName ? " · " + state.modelName : ""}{state.modelError ? " · " + state.modelError : ""}{state.modelReviewedAt ? " · Last model attempt " + new Date(state.modelReviewedAt).toLocaleString() : ""}</p>
      </> : null}
      {state.settings.scope === "selected" || state.settings.scope === "exclude_selected" ? (
        <div className="mt-3 max-h-64 space-y-3 overflow-y-auto rounded-panel border border-line p-2">
          {state.settings.scope === "selected" ? (
            <div className="space-y-2">
              <p className="px-1 text-xs font-semibold uppercase tracking-wide text-muted">Projects</p>
              {projectSelectable.map(project => <label key={project.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={state.settings.selectedProjectIds.includes(project.id)} onChange={event => chooseProject(project.id, event.target.checked)} />
                <span className="min-w-0 flex-1 truncate">{project.name}</span>{project.archived || project.lifecycle === "archived" ? <span className="text-xs text-muted">Archived</span> : null}
              </label>)}
            </div>
          ) : null}
          <div className="space-y-2">
            <p className="px-1 text-xs font-semibold uppercase tracking-wide text-muted">Conversations</p>
            {selectable.map(chat => <label key={chat.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={(state.settings.scope === "selected" ? state.settings.selectedChatIds : state.settings.excludedChatIds).includes(chat.id)} onChange={event => chooseChat(chat.id, event.target.checked)} />
              <span className="min-w-0 flex-1 truncate">{chat.title}</span>{chat.archived ? <span className="text-xs text-muted">Archived</span> : null}
            </label>)}
          </div>
        </div>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        <span>{state.index.length.toLocaleString()} user messages indexed</span>
        <span>{new Set(state.index.map(item => item.chatId)).size} conversations</span>
        <span>Last index: {state.lastIndexedAt ? new Date(state.lastIndexedAt).toLocaleString() : "Not run"}</span>
        <span>Last review: {state.lastReviewedAt ? new Date(state.lastReviewedAt).toLocaleString() : "Not run"}</span>
      </div>
      {state.summaries.length > 0 ? <details className="mt-3 rounded-panel border border-line p-3">
        <summary className="min-h-11 cursor-pointer text-sm font-semibold">Conversation context index ({state.summaries.length})</summary>
        <p className="mb-2 text-xs text-muted">Recent user-authored context digests. These help connect older conversations; source messages are still required for every suggestion.</p>
        <ul className="max-h-72 space-y-2 overflow-y-auto">
          {state.summaries.slice(0, 20).map(summary => <li key={summary.chatId} className="border-t border-line pt-2">
            <p className="text-sm font-medium">{summary.chatTitle || "Untitled conversation"}</p>
            <p className="text-xs text-muted">{summary.messageCount.toLocaleString()} user messages · {summary.lastMessageAt ? new Date(summary.lastMessageAt).toLocaleString() : "No timestamp"}</p>
            <p className="mt-1 text-sm">{summary.summary}</p>
            {summary.keywords.length ? <p className="mt-1 text-xs text-muted">Topics: {summary.keywords.slice(0, 8).join(" · ")}</p> : null}
          </li>)}
        </ul>
      </details> : null}
      <p className="mt-2 text-xs text-muted">Privacy: indexing is off until enabled. Only your selected account scope is scanned. Rule-based extraction always runs. Model-assisted review is opt-in and defaults to local-only Ollama; if the selected provider is unavailable, rule-based suggestions remain. A detected date or task is evidence for review, not proof of your intent.</p>
      {pending.length ? <ul className="mt-3 space-y-3">
        {pending.map(suggestion => {
          const timeZone = timeZones[suggestion.id] ?? suggestion.timeZone;
          const input = edits[suggestion.id] ?? scheduleDateTimeInput(suggestion.dueAt, timeZone);
          const recurrence = recurrences[suggestion.id] ?? 0;
          const days = selectedWeekdays[suggestion.id] ?? [];
          return <li key={suggestion.id} className="rounded-panel border border-line p-3">
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-semibold">{suggestion.title}</p>
              <span className="rounded-full border border-line px-2 py-0.5 text-[11px] text-muted">{suggestion.confidence} confidence</span>
              <span className="text-[11px] text-muted">{suggestion.dateKind} date · {suggestion.timeKind} time</span>
            </div>
            <label className="mt-3 block text-xs font-semibold text-muted">Reminder details
              <textarea value={descriptions[suggestion.id] ?? suggestion.description} onChange={event => setDescriptions(prev => ({ ...prev, [suggestion.id]: event.target.value }))} rows={3} maxLength={500} className="mt-1 min-h-20 w-full rounded-panel border border-line bg-bg px-3 py-2 text-sm font-normal text-fg" />
            </label>
            <label className="mt-3 block text-xs font-semibold text-muted">Reminder title
              <input maxLength={80} value={titles[suggestion.id] ?? suggestion.title} onChange={event => setTitles(prev => ({ ...prev, [suggestion.id]: event.target.value }))} className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg" />
            </label>
            <label className="mt-3 block text-xs font-semibold text-muted">Time zone (IANA)
              <input aria-label={"Time zone for " + suggestion.title} value={timeZone} onChange={event => setTimeZones(prev => ({ ...prev, [suggestion.id]: event.target.value }))} placeholder="America/New_York" className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg" />
            </label>
            <label className="mt-3 block text-xs font-semibold text-muted">Proposed date and time ({timeZone})
              <input type="datetime-local" value={input} onChange={event => setEdits(prev => ({ ...prev, [suggestion.id]: event.target.value }))} className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg" />
            </label>
            <div className="mt-2 space-y-1">
              {suggestion.sources.map(source => <p key={source.chatId + ":" + source.messageId} className="text-xs text-muted">
                Source: <a className="underline" href={conversationSharePath(source.chatId, ["chat"])}>{source.chatTitle || "Open conversation"}</a>
                <span className="ml-1">· {new Date(source.messageAt).toLocaleString()}</span>
                <span className="mt-1 block">“{source.quote}”</span>
              </p>)}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <label className="mt-3 block text-xs font-semibold text-muted">Repeat
                <select aria-label={"Reminder recurrence for " + suggestion.title} value={recurrence} onChange={event => setRecurrences(prev => ({ ...prev, [suggestion.id]: Number(event.target.value) }))} className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg">
                  <option value={0}>Does not repeat</option><option value={60}>Every hour</option><option value={1440}>Every day</option><option value={10080}>Every week</option><option value={10081}>Selected weekdays</option><option value={10083}>Every month</option><option value={10084}>Every year</option><option value={10082}>Custom interval</option>
                </select>
              </label>
              {recurrence === 10081 ? <fieldset className="mt-2 w-full rounded-panel border border-line p-2"><legend className="px-1 text-xs font-semibold text-muted">Repeat on</legend><div className="flex flex-wrap gap-3">{WEEKDAY_OPTIONS.map(day => <label key={day.value} className="flex items-center gap-1 text-xs"><input type="checkbox" checked={days.includes(day.value)} onChange={event => setSelectedWeekdays(prev => ({ ...prev, [suggestion.id]: event.target.checked ? [...new Set([...(prev[suggestion.id] ?? []), day.value])].sort((a,b) => a-b) : (prev[suggestion.id] ?? []).filter(value => value !== day.value) }))} />{day.label}</label>)}</div></fieldset> : null}
              {recurrence === 10082 ? <label className="mt-2 block w-full text-xs font-semibold text-muted">Repeat every (minutes)<input type="number" min={5} max={10079} step={1} value={customIntervals[suggestion.id] ?? 30} onChange={event => setCustomIntervals(prev => ({ ...prev, [suggestion.id]: Number(event.target.value) }))} className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg" /></label> : null}
              {recurrence === 10083 ? <p className="mt-2 w-full text-xs text-muted">Uses the same calendar day each month. Days 29–31 fall back to the last day of shorter months.</p> : null}
              {recurrence === 10084 ? <p className="mt-2 w-full text-xs text-muted">Uses the same month and day each year. February 29 falls back to February 28 in non-leap years.</p> : null}
              <label className="mt-3 block w-full text-xs font-semibold text-muted">Notification method
                <select value={notificationMethods[suggestion.id] ?? "in_app"} onChange={event => setNotificationMethods(prev => ({ ...prev, [suggestion.id]: event.target.value as "in_app" | "push" | "email" | "both" }))} className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg">
                  <option value="in_app">In-app only</option><option value="push">Push notification</option><option value="email">Email</option><option value="both">Push and email</option>
                </select>
              </label>
              <p className="mt-1 w-full text-xs text-muted">Push/email require server-side VAPID or email-sender credentials plus a verified subscription/target in Settings. In-app inbox reminders remain available even when those transports are not configured.</p>
              <button type="button" disabled={ws.halted || !input} className="min-h-10 rounded-panel bg-accent px-3 text-sm font-semibold text-accent-ink" onClick={() => approve(suggestion.id)}>Approve reminder</button>
              <button type="button" className="min-h-10 rounded-panel border border-line px-3 text-sm" disabled={!onAskAdrian} onClick={() => onAskAdrian?.([
                "Review this schedule suggestion using the quoted source evidence.",
                "Do not create or change any schedule. Explain whether the sources refer to one real obligation, distinguish explicit dates from inferred ones, identify missing details and possible conflicts, and recommend an appropriate reminder only if the evidence supports it.",
                "Suggestion: " + suggestion.title,
                "Description: " + (descriptions[suggestion.id] ?? suggestion.description),
                "Proposed date: " + (suggestion.dueAt ?? "not known") + " (" + suggestion.dateKind + "; " + timeZone + ")",
                "Sources:",
                ...suggestion.sources.map(source => "- " + source.chatTitle + " [" + source.chatId + "/" + source.messageId + "] · " + source.messageAt + " · “" + source.quote + "”"),
              ].join("\n"))}>Ask Adrian</button>
              <button type="button" disabled={ws.halted} className="min-h-10 rounded-panel border border-line px-3 text-sm" onClick={() => setWs(prev => setScheduleSuggestionStatus(prev, suggestion.id, "snoozed", new Date().toISOString(), undefined, new Date(Date.now() + 86_400_000).toISOString()))}>Snooze 24 hours</button>
              <button type="button" disabled={ws.halted} className="min-h-10 rounded-panel border border-line px-3 text-sm" onClick={() => setWs(prev => setScheduleSuggestionStatus(prev, suggestion.id, "rejected"))}>Not a reminder</button>
            </div>
          </li>;
        })}
      </ul> : <p className="mt-3 text-sm text-muted">{state.settings.scope === "disabled" ? "Conversation discovery is off. Enable a scope to start indexing." : "No pending suggestions. New suggestions appear here after a review."}</p>}
      {error ? <p role="alert" className="mt-2 text-sm text-danger">{error}</p> : null}
    </section>
  );
}
