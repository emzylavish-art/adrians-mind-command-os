/** Visible when the saved Notion check rejects or returns no message. */
export const NOTION_CHECK_UNREACHABLE =
  "Notion could not be reached. The saved write remains open for review.";

export type NotionRecoveryCheck = { id: string; pending: boolean; message: string };

export type NotionCheckRequest = { id: string; generation: number };

/**
 * Apply a Control Center Notion check only to the request that is still current.
 * A rejected or empty result clears pending and stays recoverable. A stale owner,
 * recovery id, or navigation generation is ignored.
 */
export function applyNotionRecoveryCheck(
  current: NotionRecoveryCheck | null,
  request: NotionCheckRequest,
  active: NotionCheckRequest | null,
  result: { ok: true; message: string } | { ok: false },
): NotionRecoveryCheck | null {
  if (!active || active.generation !== request.generation || active.id !== request.id) return current;
  if (!current || current.id !== request.id || !current.pending) return current;
  const message = result.ok ? result.message.trim() : "";
  return { id: request.id, pending: false, message: message || NOTION_CHECK_UNREACHABLE };
}

/** A finished check stays visible after its entry closes. A pending check does not follow a different entry. */
export function visibleNotionCheck(check: NotionRecoveryCheck | null, recoveryId: string | null): NotionRecoveryCheck | null {
  if (!check || (check.pending && check.id !== recoveryId)) return null;
  return check;
}
