/** A job status is a last report, not a live process check. */
export function workTaskStatus(status: unknown): { label: string; tone: "muted" | "active" | "success" | "attention" } {
  if (status == null) return { label: "No Build task selected", tone: "muted" };
  switch (status) {
    case "queued": return { label: "Last reported: queued", tone: "active" };
    case "running": return { label: "Last reported: running", tone: "active" };
    case "cancel_requested": return { label: "Last reported: cancellation requested", tone: "attention" };
    case "cancelled": return { label: "Last reported: cancelled", tone: "attention" };
    case "done": return { label: "Last reported: completed", tone: "success" };
    case "error": return { label: "Last reported: error", tone: "attention" };
    case "timeout": return { label: "Last reported: timed out", tone: "attention" };
    default: return { label: "Build task status unconfirmed", tone: "attention" };
  }
}

/** Only terminal reports can describe a handoff as completed or not completed. */
export function buildHandoffCompleted(status: unknown): boolean | undefined {
  if (status === "done") return true;
  if (status === "error" || status === "cancelled") return false;
  return undefined;
}

/** A direct ACP reply is complete only when the successful response carries its expected turn receipt. */
export function directBuildTurnCompleted(httpOk: boolean, value: unknown): boolean {
  if (!httpOk || !value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  const verification = row.verification as Record<string, unknown> | null | undefined;
  return row.ok === true && row.executed === true && row.requestDispatched === true && row.runtime === undefined && row.jobId === undefined &&
    (row.error === undefined || row.error === null || row.error === "") && typeof row.sessionId === "string" && Boolean(row.sessionId.trim()) &&
    typeof row.operationId === "string" && Boolean(row.operationId.trim()) && typeof row.mode === "string" && Boolean(row.mode.trim()) &&
    typeof row.processAlive === "boolean" && typeof row.output === "string" && typeof row.outputComplete === "boolean" && Array.isArray(row.toolReceipts) &&
    !!verification && typeof verification === "object" && typeof verification.implementation === "string" && Array.isArray(verification.checks);
}
