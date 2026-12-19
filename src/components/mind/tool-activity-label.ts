/** Describe only states returned by the tool timeline; a terminal row is not necessarily successful. */
export function toolActivityLabel(statuses: readonly string[]): string {
  if (statuses.includes("running")) return "Tools running";
  if (statuses.includes("awaiting_confirmation")) return "Tools awaiting confirmation";
  if (statuses.includes("queued")) return "Tools queued";
  if (statuses.includes("failed") || statuses.includes("timed_out")) return "Tool activity needs attention";
  if (statuses.includes("cancelled")) return "Tool activity stopped";
  if (statuses.length > 0 && statuses.every((status) => status === "completed")) return "Tool activity completed";
  return "Tool activity";
}

/** Tool-level receipt associations cannot identify individual repeated calls. */
export function unambiguousToolReceiptIds(rows: readonly { toolId: string; auditId: string | null }[]): Set<string> {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.toolId, (counts.get(row.toolId) ?? 0) + 1);
  return new Set(rows.filter((row) => row.auditId && counts.get(row.toolId) === 1).map((row) => row.toolId));
}
