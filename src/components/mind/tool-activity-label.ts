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
