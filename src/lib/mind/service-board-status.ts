/**
 * ServiceBoard OAuth status probe helpers.
 * MCP Integration (02b2703) already maps 401/403/5xx/network to an honest
 * "Connection status could not be read" terminal OauthStatus. This module adds
 * the hang timeout, explicit non-JSON handling, and shared copy/constants so
 * Retry + regression tests stay in one place without fighting that shape.
 */

/** Same budget as READINESS_PROBE_TIMEOUT_MS (use-connector-readiness). */
export const OAUTH_STATUS_FETCH_TIMEOUT_MS = 10_000;

export type OauthStatusPayload = {
  state: "connected" | "not_configured" | "not_connected" | "unavailable" | string;
  detail: string;
  workspaceName?: string;
  accountLabel?: string;
  connectedAt?: string;
  workspaceId?: string;
  scopes?: string[];
  scopeEvidence?: "provider" | "requested" | "unknown";
  authorization?: "saved" | "expired";
  expiresAt?: string;
  recovery?: { status: string; detail: string; at: string };
  accounts?: {
    accountId: string;
    accountLabel?: string;
    connectedAt: string;
    scopes?: string[];
    scopeEvidence?: "provider" | "requested" | "unknown";
    authorization?: "saved" | "expired";
    expiresAt?: string;
    recovery?: { status: string; detail: string; at: string };
  }[];
};

export const STATUS_UNAVAILABLE_DETAIL = "Connection status could not be read.";
export const STATUS_UNAVAILABLE_SIGNIN_DETAIL = "Connection status could not be read (sign in required).";

export function isStatusUnavailable(oauth: OauthStatusPayload | null | undefined): boolean {
  if (!oauth) return false;
  if (oauth.state === "unavailable") return true;
  return /status could not be read/i.test(oauth.detail);
}

export function unavailableStatus(httpStatus?: number): OauthStatusPayload {
  if (httpStatus === 401 || httpStatus === 403) {
    return { state: "unavailable", detail: STATUS_UNAVAILABLE_SIGNIN_DETAIL };
  }
  return { state: "unavailable", detail: STATUS_UNAVAILABLE_DETAIL };
}

export type FetchOauthStatusDeps = {
  fetchFn?: typeof fetch;
  bearer?: string | null;
  timeoutMs?: number;
  signal?: AbortSignal;
};

/**
 * Fetch one connector /status. Always resolves to a terminal OauthStatusPayload
 * (never throws): success body, not_configured, or unavailable after 401/403/5xx,
 * network rejection, hang/timeout, or non-JSON body.
 */
export async function fetchOauthStatusPayload(
  url: string,
  deps: FetchOauthStatusDeps = {},
): Promise<OauthStatusPayload> {
  const fetchFn = deps.fetchFn ?? fetch;
  const timeoutMs = deps.timeoutMs ?? OAUTH_STATUS_FETCH_TIMEOUT_MS;
  const timeoutController = new AbortController();
  const timeoutHandle = setTimeout(() => timeoutController.abort(), timeoutMs);
  const signal =
    deps.signal && typeof AbortSignal.any === "function" ? AbortSignal.any([deps.signal, timeoutController.signal]) : timeoutController.signal;

  try {
    const res = await fetchFn(url, { credentials: "include", cache: "no-store", signal, ...(deps.bearer ? { headers: { authorization: `Bearer ${deps.bearer}` } } : {}) });
    const text = await res.text().catch(() => "");
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        return unavailableStatus(res.status);
      }
    }
    if (!res.ok || !body || typeof body !== "object") {
      // Our own OAuth status routes return a small fixed, sanitised failure
      // message. Preserve it for an actionable 503 card, but never echo
      // arbitrary upstream exception strings or HTML into the interface.
      if (res.status === 503 && body && typeof body === "object") {
        const failure = body as Record<string, unknown>;
        const detail = failure.detail;
        if (failure.state === "unavailable" && typeof detail === "string" &&
            /^Connection status could not be read \(server unavailable\)\.$/.test(detail)) {
          return { state: "unavailable", detail };
        }
      }
      return unavailableStatus(res.status);
    }
    const record = body as Record<string, unknown>;
    const state = typeof record.state === "string" ? record.state : "";
    if (!state) return unavailableStatus(res.status);
    const detail =
      typeof record.detail === "string" && record.detail.trim() ? record.detail : STATUS_UNAVAILABLE_DETAIL;
    const status: OauthStatusPayload = { state, detail };
    if (typeof record.workspaceName === "string") status.workspaceName = record.workspaceName;
    if (typeof record.accountLabel === "string") status.accountLabel = record.accountLabel;
    if (typeof record.connectedAt === "string") status.connectedAt = record.connectedAt;
    if (typeof record.workspaceId === "string") status.workspaceId = record.workspaceId.slice(0, 100);
    if (Array.isArray(record.scopes)) status.scopes = record.scopes.filter((scope): scope is string => typeof scope === "string" && scope.length <= 500).slice(0, 80);
    if (record.scopeEvidence === "provider" || record.scopeEvidence === "requested" || record.scopeEvidence === "unknown") status.scopeEvidence = record.scopeEvidence;
    if (record.authorization === "saved" || record.authorization === "expired") status.authorization = record.authorization;
    if (typeof record.expiresAt === "string") status.expiresAt = record.expiresAt;
    const recovery = record.recovery as Record<string, unknown> | null;
    if (recovery && typeof recovery.status === "string" && typeof recovery.detail === "string" && typeof recovery.at === "string") status.recovery = { status: recovery.status.slice(0, 80), detail: recovery.detail.slice(0, 600), at: recovery.at };
    if (Array.isArray(record.accounts)) {
      status.accounts = record.accounts.slice(0, 100).flatMap((value) => {
        if (!value || typeof value !== "object") return [];
        const row = value as Record<string, unknown>;
        if (typeof row.accountId !== "string" || typeof row.connectedAt !== "string") return [];
        const account: NonNullable<OauthStatusPayload["accounts"]>[number] = {
          accountId: row.accountId.slice(0, 200),
          connectedAt: row.connectedAt,
        };
        if (typeof row.accountLabel === "string") account.accountLabel = row.accountLabel.slice(0, 254);
        if (Array.isArray(row.scopes)) account.scopes = row.scopes.filter((scope): scope is string => typeof scope === "string" && scope.length <= 500).slice(0, 80);
        if (row.scopeEvidence === "provider" || row.scopeEvidence === "requested" || row.scopeEvidence === "unknown") account.scopeEvidence = row.scopeEvidence;
        if (row.authorization === "saved" || row.authorization === "expired") account.authorization = row.authorization;
        if (typeof row.expiresAt === "string") account.expiresAt = row.expiresAt;
        const grantRecovery = row.recovery as Record<string, unknown> | null;
        if (grantRecovery && typeof grantRecovery.status === "string" && typeof grantRecovery.detail === "string" && typeof grantRecovery.at === "string") {
          account.recovery = { status: grantRecovery.status.slice(0, 80), detail: grantRecovery.detail.slice(0, 600), at: grantRecovery.at };
        }
        return [account];
      });
    }
    return status;
  } catch {
    return unavailableStatus();
  } finally {
    clearTimeout(timeoutHandle);
  }
}

/** Catalogue actions must follow actual grant status, not the presence of a provider card. */
export function catalogueOauthAction(status: OauthStatusPayload | null | undefined): "check" | "connect" | "reconnect" | "review" | "unavailable" {
  if (!status || isStatusUnavailable(status)) return "check";
  if (status.recovery?.status === "revocation_unknown") return "review";
  if (status.state === "not_configured") return "unavailable";
  if ((status.state === "connected" || status.state === "not_connected" || status.state === "disconnected") &&
      (status.authorization === "expired" || status.recovery?.status === "reconnect_required")) return "reconnect";
  if (status.state === "connected") return "review";
  if (status.state === "not_connected" || status.state === "disconnected") return "connect";
  return "unavailable";
}
