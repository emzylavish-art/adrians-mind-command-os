/**
 * Paperclip read-only bridge. An *actual* connected Paperclip service is
 * required: neither repo agent templates nor GitHub CI mean agents are alive.
 *
 * Endpoint contract verified against paperclipai/paperclip:
 * GET /api/health
 * GET /api/companies/:companyId/agents
 * GET /api/companies/:companyId/heartbeat-runs?summary=true&limit=25
 *
 * Never expose the Paperclip board key or accept an arbitrary user URL.
 */
import {
  pinnedHttpFetch,
  resolveAndPinMcpHostname,
  type ResolvePinResult,
} from "./mcp/http-dns-pin.ts";
import { sharedIntegrationCircuits, type CircuitRegistry } from "./integration-resilience.ts";

export const PAPERCLIP_CIRCUIT_KEY = "paperclip:snapshot";

export type PaperclipAgentPublic = {
  id: string; name: string; role: string; status: string;
};
export type PaperclipRunPublic = {
  id: string; agentId: string; status: string; startedAt: string | null; finishedAt: string | null;
};
export type PaperclipSnapshot = {
  state: "not_configured" | "unavailable" | "connected";
  message: string;
  checkedAt: string;
  agents: PaperclipAgentPublic[];
  runs: PaperclipRunPublic[];
};

type SafeResponse = { ok: boolean; status: number; text: () => Promise<string>; headers?: { get(name: string): string | null } };
type RequestFn = (url: URL, ip: string, host: string, init: RequestInit & { signal?: AbortSignal }) => Promise<SafeResponse>;
type PinFn = (host: string) => Promise<ResolvePinResult>;

const NO_AGENT_RUNTIME = "No Paperclip service has been verified. Agent templates are not live agents.";
/** A globally configured Paperclip company is never visible to all app users.
 * Only the explicitly bound Adrian's Mind owner may query its agent roster.
 */
export function paperclipOwnerAllowed(userId: string, env: Record<string, string | undefined>): boolean {
  const configuredOwner = env.PAPERCLIP_OWNER_USER_ID?.trim() || "";
  return configuredOwner.length > 0 && configuredOwner === userId;
}

export function paperclipConfig(env: Record<string, string | undefined>): {
  base: URL; key: string; companyId: string;
} | null {
  const raw = env.PAPERCLIP_API_URL?.trim();
  const key = env.PAPERCLIP_API_KEY?.trim();
  const companyId = env.PAPERCLIP_COMPANY_ID?.trim();
  if (!raw || !key || !companyId || !/^[a-zA-Z0-9_-]{4,100}$/.test(companyId)) return null;
  let base: URL;
  try { base = new URL(raw); } catch { return null; }
  if (base.protocol !== "https:" || base.username || base.password || base.search ||
      base.hash || !["", "/"].includes(base.pathname) ||
      base.hostname.toLowerCase() === "localhost" ||
      base.hostname.endsWith(".local")) return null;
  return { base, key, companyId };
}

const fail = (state: PaperclipSnapshot["state"], message: string): PaperclipSnapshot =>
  ({ state, message, agents: [], runs: [], checkedAt: new Date().toISOString() });

async function getJson(
  url: URL,
  config: { key: string },
  ip: string,
  hostname: string,
  request: RequestFn,
  callerSignal?: AbortSignal,
): Promise<{ ok: true; value: unknown } | { ok: false; status: number; retryAfterHeader?: string | null; answered?: boolean }> {
  const requestSignal = callerSignal ? AbortSignal.any([callerSignal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000);
  try {
    const result = await request(url, ip, hostname, {
      method: "GET", redirect: "error",
      headers: { accept: "application/json", authorization: "Bearer " + config.key },
      signal: requestSignal,
    });
    if (!result.ok) return { ok: false, status: result.status, retryAfterHeader: result.status === 429 ? result.headers?.get("retry-after") ?? null : null };
    let raw = "";
    try {
      raw = await result.text();
    } catch (caught) {
      // A deadline-aborted body read is still a transport outage, even after a
      // 2xx status line. Other body defects are answered malformed replies.
      const timedOut = (caught instanceof Error && caught.name === "TimeoutError") ||
        (requestSignal.aborted && requestSignal.reason instanceof Error && requestSignal.reason.name === "TimeoutError");
      if (timedOut) return { ok: false, status: 408 };
      return { ok: false, status: 502, answered: true };
    }
    // A 2xx with an oversize or unparseable body is a malformed upstream reply,
    // not an outage: tag it answered so the breaker does not stay half-open.
    if (raw.length > 600_000) return { ok: false, status: 502, answered: true };
    try { return { ok: true, value: JSON.parse(raw) as unknown }; }
    catch { return { ok: false, status: 502, answered: true }; }
  } catch {
    return { ok: false, status: 502 };
  }
}

export async function getPaperclipSnapshot(
  env: Record<string, string | undefined> = process.env,
  deps: { pin?: PinFn; request?: RequestFn; circuits?: CircuitRegistry | null; signal?: AbortSignal } = {},
): Promise<PaperclipSnapshot> {
  const config = paperclipConfig(env);
  if (!config) return fail("not_configured", NO_AGENT_RUNTIME);
  // Injected request without a registry (tests) stays exempt; production uses the shared breaker.
  const circuits = deps.circuits === undefined
    ? (deps.request ? null : sharedIntegrationCircuits)
    : deps.circuits;
  const admitted = circuits ? circuits.admit(PAPERCLIP_CIRCUIT_KEY) : null;
  if (admitted && !admitted.allowed) {
    return fail("unavailable", "Paperclip status checks are paused after repeated upstream failures. No agents were queried. Try again explicitly after " + (admitted.retryAt ?? "the cooldown") + ".");
  }
  const pinFn = deps.pin ?? resolveAndPinMcpHostname;
  const requestFn: RequestFn = deps.request ?? ((url, ip, host, init) => pinnedHttpFetch(url, ip, host, init));
  const pinned = await pinFn(config.base.hostname);
  if (!pinned.ok) {
    // This host is not a permitted public HTTPS target (a local policy refusal,
    // not an upstream outage), so do not hold a half-open trial lease on it.
    circuits?.success(PAPERCLIP_CIRCUIT_KEY);
    return fail("unavailable", "Paperclip server could not be reached through a permitted public HTTPS host.");
  }

  const root = config.base.origin;
  const health = await getJson(new URL("/api/health", root), config, pinned.pinnedAddress, pinned.hostname, requestFn, deps.signal);
  if (!health.ok || !health.value || typeof health.value !== "object" ||
      (health.value as { status?: unknown }).status !== "ok") {
    const answered = !health.ok && health.answered === true;
    const upstream = !health.ok && !answered ? health.status : 0;
    if (circuits && (upstream === 429 || upstream >= 500 || upstream === 408)) {
      circuits.failure(PAPERCLIP_CIRCUIT_KEY, { status: upstream || null, retryAfterHeader: !health.ok ? health.retryAfterHeader ?? null : null });
    } else {
      // A non-retryable refusal (401/403/404) or a 2xx health body with the wrong
      // shape means Paperclip answered; release any half-open trial lease.
      circuits?.success(PAPERCLIP_CIRCUIT_KEY);
    }
    return fail("unavailable", "Paperclip health check failed. No agents were marked as live.");
  }
  const company = encodeURIComponent(config.companyId);
  const agentsResult = await getJson(new URL("/api/companies/" + company + "/agents", root), config, pinned.pinnedAddress, pinned.hostname, requestFn, deps.signal);
  const runsResult = await getJson(new URL("/api/companies/" + company + "/heartbeat-runs?summary=true&limit=25", root), config, pinned.pinnedAddress, pinned.hostname, requestFn, deps.signal);
  if (!agentsResult.ok || !runsResult.ok ||
      !Array.isArray(agentsResult.value) || !Array.isArray(runsResult.value)) {
    const answered = (!agentsResult.ok && agentsResult.answered === true) || (!runsResult.ok && runsResult.answered === true);
    const bad = !answered ? (!agentsResult.ok ? agentsResult.status : (!runsResult.ok ? runsResult.status : 0)) : 0;
    if (circuits && (bad === 429 || bad >= 500 || bad === 408)) {
      const badHeader = !agentsResult.ok ? agentsResult.retryAfterHeader ?? null : (!runsResult.ok ? runsResult.retryAfterHeader ?? null : null);
      circuits.failure(PAPERCLIP_CIRCUIT_KEY, { status: bad || null, retryAfterHeader: badHeader });
    } else {
      circuits?.success(PAPERCLIP_CIRCUIT_KEY);
    }
    return fail("unavailable", "Paperclip agent or heartbeat access was refused or returned invalid data.");
  }
  const agents: PaperclipAgentPublic[] = agentsResult.value
    .filter((raw): raw is Record<string, unknown> => !!raw && typeof raw === "object" && !Array.isArray(raw))
    .filter((raw) => typeof raw.id === "string" && typeof raw.name === "string")
    .slice(0, 100)
    .map((raw) => ({
      id: String(raw.id).slice(0, 100),
      name: String(raw.name).slice(0, 120),
      role: typeof raw.role === "string" ? raw.role.slice(0, 80) : "",
      status: typeof raw.status === "string" ? raw.status.slice(0, 80) : "unknown",
    }));
  const runs: PaperclipRunPublic[] = runsResult.value
    .filter((raw): raw is Record<string, unknown> => !!raw && typeof raw === "object" && !Array.isArray(raw))
    .filter((raw) => typeof raw.id === "string" && typeof raw.agentId === "string")
    .slice(0, 25)
    .map((raw) => ({
      id: String(raw.id).slice(0, 100),
      agentId: String(raw.agentId).slice(0, 100),
      status: typeof raw.status === "string" ? raw.status.slice(0, 80) : "unknown",
      startedAt: typeof raw.startedAt === "string" ? raw.startedAt.slice(0, 40) : null,
      finishedAt: typeof raw.finishedAt === "string" ? raw.finishedAt.slice(0, 40) : null,
    }));
  circuits?.success(PAPERCLIP_CIRCUIT_KEY);
  return {
    state: "connected",
    message: "Paperclip API verified. Agent and heartbeat records were retrieved from the configured company.",
    checkedAt: new Date().toISOString(), agents, runs,
  };
}
