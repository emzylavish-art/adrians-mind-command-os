/** Safe API response for errors while reading OAuth connection status.
 * Never echo upstream exception text, database URLs, tokens, or credentials.
 */
export function oauthStatusFailure(error: unknown): {
  status: 401 | 503;
  body: { ok: false; state: "unavailable"; detail: string; error: string };
} {
  const unauthorized = error instanceof Error &&
    (error.message === "Unauthorized" || error.name === "UnauthorizedError");
  if (unauthorized) {
    return {
      status: 401,
      body: {
        ok: false, state: "unavailable",
        detail: "Connection status could not be read (sign in required).",
        error: "Sign in is required.",
      },
    };
  }
  return {
    status: 503,
    body: {
      ok: false, state: "unavailable",
      detail: "Connection status could not be read (server unavailable).",
      error: "The connection status service is unavailable.",
    },
  };
}

type StoredGrant = { state: string; detail: string };

/** A saved Google grant is not a working Drive connection until a file list is accepted. */
export function applyDriveListResult<T extends StoredGrant>(stored: T, listed: { ok: true } | { ok: false; error: string }): T {
  if (stored.state !== "connected" || listed.ok) return stored;
  return { ...stored, state: "not_connected", detail: listed.error };
}
