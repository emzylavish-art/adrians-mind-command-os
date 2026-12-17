/**
 * Pure helpers for the public /shared-chat reader.
 *
 * Share links carry a 64-hex token in the URL fragment. The fragment never
 * reaches a server, so a reader who must sign in first needs a same-tab way to
 * carry the token across the login round-trip: a short-lived sessionStorage
 * handoff consumed exactly once on return.
 */

export const SHARE_TOKEN_PATTERN = /^[0-9a-f]{64}$/;
export const PENDING_SHARE_TOKEN_KEY = "amcos.shared-chat.pending";

export function isShareToken(value: unknown): value is string {
  return typeof value === "string" && SHARE_TOKEN_PATTERN.test(value);
}

/** Read a valid token out of `location.hash` (with or without the leading #). */
export function readShareTokenFromHash(hash: string): string | null {
  const token = hash.startsWith("#") ? hash.slice(1) : hash;
  return isShareToken(token) ? token : null;
}

/** Store the token for the post-login return. Returns false when storage refuses. */
export function stashPendingShareToken(
  storage: Pick<Storage, "setItem">,
  token: unknown,
): boolean {
  if (!isShareToken(token)) return false;
  try {
    storage.setItem(PENDING_SHARE_TOKEN_KEY, token);
    return true;
  } catch {
    return false;
  }
}

/**
 * Read and clear the handoff token exactly once. A malformed leftover value is
 * removed so it cannot resurrect a stale reader on a later visit.
 */
export function consumePendingShareToken(
  storage: Pick<Storage, "getItem" | "removeItem">,
): string | null {
  try {
    const token = storage.getItem(PENDING_SHARE_TOKEN_KEY);
    storage.removeItem(PENDING_SHARE_TOKEN_KEY);
    return isShareToken(token) ? token : null;
  } catch {
    return null;
  }
}
