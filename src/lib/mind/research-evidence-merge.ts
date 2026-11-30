import type { ResearchSource, ResearchStep } from "./research.ts";

/** A failed or weaker recheck must not erase the last successfully inspected passage.
 * Revisions retain older successful captures; a newer successful inspection can replace the current view.
 */
export function mergeSourceObservations(before: ResearchSource[], after: ResearchSource[]): ResearchSource[] {
  const rows = new Map<string, ResearchSource>();
  for (const item of [...before, ...after]) {
    const previous = rows.get(item.url);
    if (!previous) { rows.set(item.url, item); continue; }
    const inspected = previous.status === "inspected" && Boolean(previous.fetchedAt && previous.contentHash && previous.excerpt);
    const newInspection = item.status === "inspected" && Boolean(item.fetchedAt && item.contentHash && item.excerpt);
    if (newInspection) {
      if (!inspected || Date.parse(item.fetchedAt!) >= Date.parse(previous.fetchedAt!)) rows.set(item.url, { ...item, latestCheck: undefined });
      continue;
    }
    if (inspected && item.status !== "inspected") {
      const at = item.latestCheck?.at ?? item.fetchedAt ?? item.at ?? item.retrievedAt ?? null;
      const latest = previous.latestCheck?.at ?? previous.fetchedAt;
      if (at && latest && Date.parse(at) < Date.parse(latest)) continue;
      rows.set(item.url, { ...previous, latestCheck: { status: item.status, at, ...(item.error ? { error: item.error } : {}) } });
      continue;
    }
    // A provider snippet is retained when a subsequent lookup yields no new passage.
    if (previous.status === "snippet" && previous.excerpt && (item.status === "inaccessible" || item.status === "discovered")) {
      rows.set(item.url, { ...previous, latestCheck: { status: item.status, at: item.at ?? item.retrievedAt ?? null, ...(item.error ? { error: item.error } : {}) } });
    } else rows.set(item.url, item);
  }
  return [...rows.values()];
}

/** A later failed attempt is evidence of a failed retry, not proof that earlier coverage vanished. */
export function mergeSearchCoverage(before: ResearchStep[], after: ResearchStep[]): ResearchStep[] {
  const rows = new Map<string, ResearchStep>();
  for (const step of [...before, ...after]) {
    if (!rows.get(step.query)?.ok || step.ok) rows.set(step.query, step);
  }
  return [...rows.values()];
}
