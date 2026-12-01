import type { ResearchSource, ResearchStep } from "./research.ts";

function validDate(value: string | null | undefined): number | null {
  const time = value ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : null;
}

export function isInspectedSource(source: ResearchSource): boolean {
  return source.status === "inspected" && validDate(source.fetchedAt) !== null && Boolean(source.contentHash && source.excerpt);
}

function normalizeObservation(source: ResearchSource): ResearchSource {
  if (source.status !== "inspected" || isInspectedSource(source)) return source;
  return { ...source, status: "inaccessible", fetchedAt: null, contentHash: null,
    error: "Inspection metadata was incomplete; this observation is not verified as a retrieved passage." };
}

/** Keep the last valid captured passage and the latest weaker check separately.
 * A late-arriving successful capture cannot clear a newer recorded failure.
 */
export function mergeSourceObservations(before: ResearchSource[], after: ResearchSource[]): ResearchSource[] {
  const rows = new Map<string, ResearchSource>();
  for (const raw of [...before, ...after]) {
    const item = normalizeObservation(raw);
    const previous = rows.get(item.url);
    if (!previous) { rows.set(item.url, item); continue; }
    const inspected = isInspectedSource(previous);
    if (isInspectedSource(item)) {
      if (!inspected || validDate(item.fetchedAt)! >= validDate(previous.fetchedAt)!) {
        const checks = [previous.latestCheck, item.latestCheck].filter((check): check is NonNullable<ResearchSource["latestCheck"]> =>
          Boolean(check && validDate(check.at) !== null && validDate(check.at)! >= validDate(item.fetchedAt)!));
        checks.sort((a, b) => validDate(b.at)! - validDate(a.at)!);
        rows.set(item.url, { ...item, latestCheck: checks[0] });
      }
      continue;
    }
    const at = item.at ?? item.retrievedAt ?? null;
    const latest = previous.latestCheck?.at ?? previous.fetchedAt ?? previous.at ?? previous.retrievedAt;
    if (validDate(at) !== null && validDate(latest) !== null && validDate(at)! < validDate(latest)!) continue;
    const weakerStatus = item.status === "inspected" ? "inaccessible" : item.status;
    if (inspected || (previous.status === "snippet" && previous.excerpt && (weakerStatus === "inaccessible" || weakerStatus === "discovered"))) {
      rows.set(item.url, { ...previous, latestCheck: { status: weakerStatus, at, ...(item.error ? { error: item.error } : {}) } });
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
