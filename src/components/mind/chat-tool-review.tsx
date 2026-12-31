import { useId, useMemo, useState } from "react";
import { RunActivity } from "./run-activity";
import { elapsedMs, formatElapsed, timelineCounts, toolTimelineLogo, type ToolTimelineRow } from "@/lib/mind/tools-timeline";
import { toolActivityLabel, unambiguousToolReceiptIds } from "./tool-activity-label";

type ActivityFilter = "all" | "active" | "attention" | "completed" | "other";
const PAGE_SIZE = 12;

/** Group only the statuses supplied by the event stream, not presumed execution outcomes. */
export function toolActivityGroup(status: string): Exclude<ActivityFilter, "all"> {
  if (status === "running" || status === "queued" || status === "awaiting_confirmation") return "active";
  if (status === "failed" || status === "timed_out" || status === "cancelled") return "attention";
  if (status === "completed") return "completed";
  return "other";
}

export function filterToolActivity(rows: readonly ToolTimelineRow[], query: string, filter: ActivityFilter): ToolTimelineRow[] {
  const needle = query.trim().toLocaleLowerCase();
  return rows.filter(row => {
    if (filter !== "all" && toolActivityGroup(row.status) !== filter) return false;
    return !needle || [row.name, row.toolId, row.text, row.status].some(value => value.toLocaleLowerCase().includes(needle));
  });
}

/** The snapshot never upgrades a tool-level receipt into an individual-call association. */
export function toolActivitySnapshot(rows: readonly ToolTimelineRow[], allRows: readonly ToolTimelineRow[], capturedAt: string) {
  const receiptTools = unambiguousToolReceiptIds(allRows);
  return {
    description: "Snapshot of matching currently displayed Chat tool activity; not a complete execution history.",
    capturedAt,
    records: rows.map(row => ({
      name: row.name,
      toolId: row.toolId,
      status: row.status,
      detail: row.text,
      startedAtMs: row.startedAtMs,
      endedAtMs: row.endedAtMs,
      receiptId: receiptTools.has(row.toolId) ? row.auditId : null,
      receiptAssociation: row.auditId && !receiptTools.has(row.toolId) ? "ambiguous" : row.auditId ? "tool-level" : "not reported",
    })),
  };
}

export function ChatToolActivity({ rows, now, onViewAudit }: { rows: ToolTimelineRow[]; now: number; onViewAudit: (auditId: string | null) => void }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [shown, setShown] = useState(PAGE_SIZE);
  const [downloadStatus, setDownloadStatus] = useState("");
  const queryId = useId();
  const filterId = useId();
  const counts = timelineCounts(rows);
  const receiptTools = useMemo(() => unambiguousToolReceiptIds(rows), [rows]);
  const filtered = useMemo(() => filterToolActivity(rows, query, filter), [rows, query, filter]);
  const ambiguous = rows.some(row => row.auditId && !receiptTools.has(row.toolId));
  const active = rows.filter(row => toolActivityGroup(row.status) === "active").length;
  const attention = rows.filter(row => toolActivityGroup(row.status) === "attention").length;
  const completed = rows.filter(row => toolActivityGroup(row.status) === "completed").length;
  const other = rows.length - active - attention - completed;

  function downloadSnapshot() {
    let url: string | undefined;
    let link: HTMLAnchorElement | undefined;
    try {
      const snapshot = toolActivitySnapshot(filtered, rows, new Date().toISOString());
      url = URL.createObjectURL(new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json;charset=utf-8" }));
      link = document.createElement("a");
      link.href = url;
      link.download = "chat-tool-activity-snapshot.json";
      document.body.appendChild(link);
      link.click();
      setDownloadStatus(`Download requested for ${filtered.length} matching ${filtered.length === 1 ? "event" : "events"}. Check browser downloads.`);
    } catch {
      setDownloadStatus("The download could not be requested. The events remain available here.");
    } finally {
      link?.remove();
      if (url) {
        const createdUrl = url;
        window.setTimeout(() => URL.revokeObjectURL(createdUrl), 1000);
      }
    }
  }

  return <section className="w-full max-w-none rounded-panel border border-line bg-surface p-3" aria-label="Current tool activity">
    <p className="mb-2 flex items-center gap-2 text-sm font-semibold">
      <span className={`inline-block size-2 rounded-full ${counts.failed ? "bg-danger" : counts.running ? "bg-accent" : rows.every(row => row.status === "completed") ? "bg-ok" : "bg-muted"}`} />
      {toolActivityLabel(rows.map(row => row.status))} ({counts.done}/{counts.total} finished)
    </p>
    <p className="text-xs text-muted">Events shown for this Chat request are temporary and may be replaced by later activity. Finished includes unsuccessful events; this is not a complete history.</p>
    {ambiguous && <p className="mt-2 text-xs text-muted">Receipt links for repeated tools are unavailable because individual calls cannot be distinguished.</p>}
    <details className="mt-2 text-sm">
      <summary className="min-h-11 cursor-pointer content-center font-semibold">Filter and export tool activity</summary>
      <div className="grid gap-2 sm:grid-cols-2">
        <label htmlFor={queryId} className="text-xs text-muted">Find name, status or detail
          <input id={queryId} type="search" value={query} onChange={event => { setQuery(event.target.value); setShown(PAGE_SIZE); setDownloadStatus(""); }} className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm text-fg" />
        </label>
        <label htmlFor={filterId} className="text-xs text-muted">Event state
          <select id={filterId} value={filter} onChange={event => { setFilter(event.target.value as ActivityFilter); setShown(PAGE_SIZE); setDownloadStatus(""); }} className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm text-fg">
            <option value="all">All ({rows.length})</option>
            <option value="active">Pending or running ({active})</option>
            <option value="attention">Failed, timed out or cancelled ({attention})</option>
            <option value="completed">Completed ({completed})</option>
            <option value="other">Other reported states ({other})</option>
          </select>
        </label>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" disabled={!filtered.length} onClick={downloadSnapshot} className="min-h-11 rounded-panel border border-line px-3 disabled:opacity-50">Download matching events</button>
        {(query || filter !== "all") && <button type="button" onClick={() => { setQuery(""); setFilter("all"); setShown(PAGE_SIZE); setDownloadStatus(""); }} className="min-h-11 rounded-panel border border-line px-3">Clear filters</button>}
      </div>
      <p className="text-xs text-muted">The download includes every matching event, including details that may be sensitive, not only the events currently shown. It is a snapshot, not a receipt or proof of success.</p>
      {downloadStatus && <p role="status" className="mt-1 text-xs">{downloadStatus}</p>}
    </details>
    <p className="mt-2 text-xs text-muted" aria-live="polite">{filtered.length} matching {filtered.length === 1 ? "event" : "events"}{filtered.length > shown ? `; showing ${shown}` : ""}.</p>
    {filtered.length ? <RunActivity label="Tool activity" rows={filtered.slice(0, shown).map(row => ({
      id: row.id, label: row.name, detail: row.text, state: row.status, meta: formatElapsed(elapsedMs(row, now)),
      logo: toolTimelineLogo(row.toolId), receipt: row.auditId && receiptTools.has(row.toolId) ? () => onViewAudit(row.auditId) : undefined,
    }))} /> : <p className="mt-2 text-sm text-muted">No tool events match these filters.</p>}
    {shown < filtered.length && <button type="button" className="mt-2 min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => setShown(count => count + PAGE_SIZE)}>Show more events ({filtered.length - shown} remaining)</button>}
  </section>;
}
export function ToolArguments({ schema, running, draft, onEmpty }: { schema: unknown; running?: boolean; draft: string; onEmpty: () => void }) {
  const toolSchema = schema as { properties?: Record<string, { type: string }>; required?: string[] } | undefined;
  const requiredFields = toolSchema?.required ?? [];
  return (
    <div className="mb-2 min-w-0 break-words text-sm" role="status">
      {running ? "Calling tool…" : requiredFields.length ? "Enter a JSON object with the required fields below." : "Enter a JSON object or use empty arguments."}
      {!running && !requiredFields.length && !draft.trim() && (
        <button type="button" className="ml-2 min-h-11 rounded-panel border border-line px-3" onClick={onEmpty}>Use empty arguments</button>
      )}
      {toolSchema?.properties && Object.keys(toolSchema.properties).length > 0 && (
        <details className="mt-1">
          <summary className="flex min-h-11 cursor-pointer items-center">Tool parameters</summary>
          {Object.entries(toolSchema.properties).map(([name, field]) => (
            <p key={name}>{name} · {field.type} · {requiredFields.includes(name) ? "required" : "optional"}</p>
          ))}
        </details>
      )}
    </div>
  );
}
