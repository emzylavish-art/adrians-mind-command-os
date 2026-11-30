export const GITHUB_TOKEN_REFUSED = "GitHub refused the saved token. Reconnect GitHub in Connections.";

export function interpretGithubIdentity(status: number): { ok: true } | { ok: false; refused: boolean; error: string } {
  if (status >= 200 && status < 300) return { ok: true };
  if (status === 401 || status === 403) return { ok: false, refused: true, error: GITHUB_TOKEN_REFUSED };
  return { ok: false, refused: false, error: "GitHub identity could not be confirmed." };
}

/** One authenticated identity read. The token is never returned. */
export async function checkGithubIdentity(token: string, request = fetch): Promise<{ ok: true } | { ok: false; refused: boolean; error: string }> {
  try {
    const response = await request("https://api.github.com/user", {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
      headers: {
        authorization: "Bearer " + token,
        accept: "application/vnd.github+json",
        "user-agent": "adrians-mind",
        "x-github-api-version": "2022-11-28",
      },
    });
    return interpretGithubIdentity(response.status);
  } catch {
    return { ok: false, refused: false, error: "GitHub identity could not be confirmed." };
  }
}

export function applyGithubIdentityResult<T extends { state: string; detail: string }>(
  stored: T,
  checked: { ok: true } | { ok: false; refused: boolean; error: string },
): T & { recovery?: { status: "reconnect_required"; detail: string } } {
  if (stored.state !== "connected" || checked.ok) return stored;
  if (!checked.refused) return { ...stored, detail: `${stored.detail} ${checked.error}` };
  return {
    ...stored,
    state: "not_connected",
    detail: checked.error,
    recovery: { status: "reconnect_required", detail: checked.error },
  };
}
