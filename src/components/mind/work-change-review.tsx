import { useId, useMemo, useState } from "react";
import type { BuildStoredReceipt } from "@/lib/mind/kimi/build-result";

type RecordedChange = NonNullable<BuildStoredReceipt["filesChanged"]>[number];
type ReviewedSave = { path: string; before: string; after: string };
type Evidence =
  | { id: string; path: string; source: "event" }
  | { id: string; path: string; source: "receipt"; change: RecordedChange }
  | { id: string; path: string; source: "save"; change: ReviewedSave };
type SourceFilter = "all" | Evidence["source"];

/** A path may have several separate pieces of evidence; never collapse them. */
export function workChangeEvidence(events: readonly string[], receipt: readonly RecordedChange[], save: ReviewedSave | null): Evidence[] {
  return [
    ...events.map((path, index) => ({ id: `event:${index}`, path, source: "event" as const })),
    ...receipt.map((change, index) => ({ id: `receipt:${index}`, path: change.path, source: "receipt" as const, change })),
    ...(save ? [{ id: "save", path: save.path, source: "save" as const, change: save }] : []),
  ];
}

function EvidenceContent({ text, label, exists }: { text: string; label: string; exists?: boolean }) {
  return <div className="min-w-0">
    <p className="font-semibold">{label}</p>
    {exists === false ? <p className="mt-1 text-muted">Not present according to this receipt.</p> : <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-panel border border-line bg-bg p-2">{text || "(empty text)"}</pre>}
  </div>;
}

export function WorkChangeReview({ events, receipt, save }: { events: readonly string[]; receipt: readonly RecordedChange[]; save: ReviewedSave | null }) {
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<SourceFilter>("all");
  const [shown, setShown] = useState(20);
  const [exportStatus, setExportStatus] = useState("");
  const queryId = useId(), sourceId = useId();
  const evidence = useMemo(() => workChangeEvidence(events, receipt, save), [events, receipt, save]);
  const needle = query.trim().toLocaleLowerCase();
  const filtered = evidence.filter(item => (source === "all" || item.source === source) && (!needle || item.path.toLocaleLowerCase().includes(needle)));
  const counts = { event: events.length, receipt: receipt.length, save: save ? 1 : 0 };

  function downloadFilteredEvidence() {
    if (!filtered.length) return;
    let url: string | undefined;
    let link: HTMLAnchorElement | undefined;
    try {
      const snapshot = {
        description: "Filtered Work change records; not a live workspace comparison or implementation verification.",
        records: filtered,
      };
      url = URL.createObjectURL(new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json;charset=utf-8" }));
      link = document.createElement("a");
      link.href = url;
      link.download = "work-change-evidence.json";
      document.body.appendChild(link);
      link.click();
      setExportStatus(`Download requested for ${filtered.length} matching ${filtered.length === 1 ? "record" : "records"}. Check your browser downloads.`);
    } catch {
      setExportStatus("The evidence download could not be requested. The records remain available to review here.");
    } finally {
      link?.remove();
      if (url) {
        const createdUrl = url;
        window.setTimeout(() => URL.revokeObjectURL(createdUrl), 1000);
      }
    }
  }

  return <section aria-label="Recorded change evidence" className="space-y-3 text-sm">
    <p className="text-xs text-muted">These are separate records, not proof that the implementation works or that the current workspace still matches. A path can appear more than once.</p>
    {evidence.length === 0 ? <p>No file-write events, receipt changes, or reviewed saves are available here.</p> : <>
      <div className="grid gap-2 sm:grid-cols-2">
        <label htmlFor={queryId} className="text-xs text-muted">Filter by path
          <input id={queryId} type="search" value={query} onChange={event => { setQuery(event.target.value); setShown(20); setExportStatus(""); }} className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm text-fg" />
        </label>
        <label htmlFor={sourceId} className="text-xs text-muted">Evidence source
          <select id={sourceId} value={source} onChange={event => { setSource(event.target.value as SourceFilter); setShown(20); setExportStatus(""); }} className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm text-fg">
            <option value="all">All evidence ({evidence.length})</option>
            <option value="event">File-write events ({counts.event})</option>
            <option value="receipt">Receipt changes ({counts.receipt})</option>
            <option value="save">Reviewed saves ({counts.save})</option>
          </select>
        </label>
      </div>
      <p className="text-xs text-muted" aria-live="polite">{filtered.length} matching {filtered.length === 1 ? "record" : "records"}.</p>
      <button type="button" disabled={!filtered.length} className="min-h-11 rounded-panel border border-line px-3 disabled:opacity-50" onClick={downloadFilteredEvidence}>Download matching records</button>
      <p className="text-xs text-muted">The download contains all matching records, including source text that may be sensitive, not just those currently shown.</p>
      {exportStatus && <p role="status" className="text-xs">{exportStatus}</p>}
      {filtered.length === 0 ? <p>No change records match these filters.</p> : <ul className="space-y-2">
        {filtered.slice(0, shown).map(item => <li key={item.id} className="rounded-panel border border-line p-3">
          {item.source === "event" ? <div><p className="break-all font-semibold">{item.path}</p><p className="mt-1 text-xs text-muted">File-write event reported. This record has no before-and-after text.</p></div> : <details>
            <summary className="min-h-11 cursor-pointer break-all font-semibold">{item.path} · {item.source === "receipt" ? "Receipt change" : "Reviewed save"}</summary>
            {item.source === "receipt" && item.change.previousPath && <p className="mb-2 break-all text-xs text-muted">Previous path in receipt: {item.change.previousPath}</p>}
            <p className="mb-2 text-xs text-muted">{item.source === "receipt" ? "Before and after text from the recorded Build receipt." : "Before and after text returned by the reviewed save."} These are snapshots, not a live file comparison.</p>
            <div className="grid gap-3 text-xs md:grid-cols-2">
              <EvidenceContent label="Before" text={item.change.before} exists={item.source === "receipt" ? item.change.beforeExists : undefined} />
              <EvidenceContent label="After" text={item.change.after} exists={item.source === "receipt" ? item.change.afterExists : undefined} />
            </div>
          </details>}
        </li>)}
      </ul>}
      {shown < filtered.length && <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => setShown(count => count + 20)}>Show more records ({filtered.length - shown} remaining)</button>}
    </>}
  </section>;
}
