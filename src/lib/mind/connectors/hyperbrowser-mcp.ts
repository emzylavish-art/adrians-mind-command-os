import type { StoredConnection } from "./store.ts";
import type { RegistryRecord } from "../mcp/registry-store.ts";
import { sharedIntegrationCircuits, type CircuitRegistry } from "../integration-resilience.ts";

export const HYPERBROWSER_MCP_URL = "https://mcp.hyperbrowser.ai/mcp/web";
export const HYPERBROWSER_OAUTH_ISSUER = "https://app.hyperbrowser.ai/oauth";
/** A caller-initiated abort is not an upstream failure; a TimeoutError (AbortSignal.timeout) still is. */
export function isCallerAbort(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

const HYPERBROWSER_OAUTH_METADATA_URL = "https://app.hyperbrowser.ai/oauth/.well-known/oauth-authorization-server";
export const HYPERBROWSER_RESOURCE_METADATA_URL = "https://mcp.hyperbrowser.ai/.well-known/oauth-protected-resource/mcp/web";
export const HYPERBROWSER_REGISTRY_PREFIX = "oauth-hyperbrowser-";
const EXPECTED_AUTHORIZATION_ENDPOINT = "https://app.hyperbrowser.ai/oauth/authorize";
const EXPECTED_TOKEN_ENDPOINT = "https://app.hyperbrowser.ai/oauth/token";
const EXPECTED_REGISTRATION_ENDPOINT = "https://app.hyperbrowser.ai/oauth/reg";
function oauthRequestSignal(callerSignal?: AbortSignal): AbortSignal {
  const deadline = AbortSignal.timeout(10_000);
  return callerSignal ? AbortSignal.any([callerSignal, deadline]) : deadline;
}
function isTimeoutFailure(error: unknown, signal: AbortSignal): boolean {
  return (error instanceof Error && error.name === "TimeoutError") ||
    (signal.aborted && signal.reason instanceof Error && signal.reason.name === "TimeoutError");
}

type OAuthMetadata = {
  issuer?: string;
  authorization_endpoint?: string;
  token_endpoint?: string;
  registration_endpoint?: string;
};

export const hyperbrowserRegistrationCircuitKey = "oauth-register:hyperbrowser";

export async function registerHyperbrowserOAuthClient(
  redirectUri: string,
  fetchImpl: typeof fetch = fetch,
  circuits?: CircuitRegistry | null,
  callerSignal?: AbortSignal,
): Promise<string> {
  const redirect = new URL(redirectUri);
  if (redirect.protocol !== "https:" && !(redirect.protocol === "http:" && ["localhost", "127.0.0.1"].includes(redirect.hostname))) {
    throw new Error("Hyperbrowser OAuth callback must use HTTPS.");
  }
  if (redirect.username || redirect.password || redirect.search || redirect.hash) {
    throw new Error("Hyperbrowser OAuth callback is invalid.");
  }
  const registry = circuits === undefined ? (fetchImpl === fetch ? sharedIntegrationCircuits : null) : circuits;
  const admitted = registry ? registry.admit(hyperbrowserRegistrationCircuitKey) : null;
  if (admitted && !admitted.allowed) {
    throw new Error("Hyperbrowser sign-in is paused after repeated upstream failures. Nothing was registered. Try again explicitly after " + (admitted.retryAt ?? "the cooldown") + ".");
  }
  let metadataResponse: Response;
  const metadataSignal = oauthRequestSignal(callerSignal);
  try {
    metadataResponse = await fetchImpl(HYPERBROWSER_OAUTH_METADATA_URL, {
      headers: { accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal: metadataSignal,
    });
  } catch (error) {
    // The request may have failed before any upstream contact (DNS, abort); the
    // failure is recorded only when it is an upstream transport failure.
    if (!isCallerAbort(error)) registry?.failure(hyperbrowserRegistrationCircuitKey, { status: null });
    else registry?.success(hyperbrowserRegistrationCircuitKey); // The caller stopped us: no outage.
    throw error;
  }
  if (!metadataResponse.ok) {
    if (metadataResponse.status === 429 || metadataResponse.status >= 500 || metadataResponse.status === 408) registry?.failure(hyperbrowserRegistrationCircuitKey, { status: metadataResponse.status, retryAfterHeader: metadataResponse.status === 429 ? metadataResponse.headers?.get("retry-after") ?? null : null });
    else registry?.success(hyperbrowserRegistrationCircuitKey);
    throw new Error("Hyperbrowser OAuth metadata is unavailable.");
  }
  let metadata: OAuthMetadata | null = null;
  try {
    metadata = await metadataResponse.json() as OAuthMetadata | null;
  } catch (error) {
    if (isTimeoutFailure(error, metadataSignal)) {
      // Our own 10 s deadline aborted the body read: an upstream timeout.
      registry?.failure(hyperbrowserRegistrationCircuitKey, { status: null });
      throw error;
    }
  }
  if (!metadata || metadata.issuer !== HYPERBROWSER_OAUTH_ISSUER ||
      metadata.authorization_endpoint !== EXPECTED_AUTHORIZATION_ENDPOINT ||
      metadata.token_endpoint !== EXPECTED_TOKEN_ENDPOINT ||
      metadata.registration_endpoint !== EXPECTED_REGISTRATION_ENDPOINT) {
    // A 2xx metadata reply with an unusable or mismatched document is a malformed
    // answer, not an outage; release any half-open trial lease before refusing.
    registry?.success(hyperbrowserRegistrationCircuitKey);
    throw new Error(metadata ? "Hyperbrowser OAuth metadata did not match its trusted issuer." : "Hyperbrowser OAuth metadata is unavailable.");
  }
  let registered: Response;
  const registrationSignal = oauthRequestSignal(callerSignal);
  try {
    registered = await fetchImpl(EXPECTED_REGISTRATION_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    cache: "no-store",
    redirect: "error",
    signal: registrationSignal,
    body: JSON.stringify({
      client_name: "Adrian's Mind OS",
      redirect_uris: [redirect.toString()],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      scope: "mcp:tools",
    }),
    });
  } catch (error) {
    if (!isCallerAbort(error)) registry?.failure(hyperbrowserRegistrationCircuitKey, { status: null });
    else registry?.success(hyperbrowserRegistrationCircuitKey); // The caller stopped us: no outage.
    throw error;
  }
  let response: { client_id?: unknown; token_endpoint_auth_method?: unknown } | null = null;
  try {
    response = await registered.json() as { client_id?: unknown; token_endpoint_auth_method?: unknown } | null;
  } catch (error) {
    if (registered.ok && isTimeoutFailure(error, registrationSignal)) {
      // The 2xx status arrived but our own deadline aborted the body read.
      registry?.failure(hyperbrowserRegistrationCircuitKey, { status: null });
      throw error;
    }
  }
  if (!registered.ok || !response || typeof response.client_id !== "string" ||
      !response.client_id.trim() || response.client_id.length > 512 ||
      (response.token_endpoint_auth_method && response.token_endpoint_auth_method !== "none")) {
    if (registered.status === 429 || registered.status >= 500 || registered.status === 408) registry?.failure(hyperbrowserRegistrationCircuitKey, { status: registered.status, retryAfterHeader: registered.status === 429 ? registered.headers?.get("retry-after") ?? null : null });
    else registry?.success(hyperbrowserRegistrationCircuitKey);
    throw new Error("Hyperbrowser did not register a public OAuth client. Nothing was connected.");
  }
  registry?.success(hyperbrowserRegistrationCircuitKey);
  return response.client_id.trim();
}

export async function savedHyperbrowserOAuthClientId(ownerId: string): Promise<string | null> {
  const { hasDurableOAuthStore, readDurableConnection } = await import("./durable-oauth.server.ts");
  const { readConnection } = await import("./store.ts");
  const grant = hasDurableOAuthStore()
    ? await readDurableConnection(ownerId, "hyperbrowser")
    : readConnection(ownerId, "hyperbrowser");
  return grant?.clientId ?? null;
}

export function hyperbrowserOAuthSchemaReady(columns: Array<{ table_name?: string; column_name?: string }>): boolean {
  const present = new Set(columns.map((column) => `${column.table_name}.${column.column_name}`));
  return present.has("mind_oauth_connections.oauth_client_id") &&
    present.has("mind_oauth_pending.oauth_client_id");
}

export function hyperbrowserConnectionPrerequisiteProblem(input: {
  serverless: boolean;
  durableDatabase: boolean;
  encryptedTokenStore: boolean;
}): string | null {
  if (input.serverless && !input.durableDatabase) {
    return "Hyperbrowser sign-in requires durable Postgres storage on Vercel. Configure DATABASE_URL or POSTGRES_URL in Production, then redeploy.";
  }
  if (!input.encryptedTokenStore) {
    return "Hyperbrowser sign-in requires CONNECTOR_TOKEN_SECRET (at least 16 characters) so OAuth tokens can be stored encrypted. Configure it in the server environment, then redeploy.";
  }
  return null;
}

export function hyperbrowserMcpRecord(grant: StoredConnection): RegistryRecord {
  if (grant.connector !== "hyperbrowser" || !grant.grantGeneration) {
    throw new Error("A current Hyperbrowser authorization generation is required.");
  }
  return {
    id: HYPERBROWSER_REGISTRY_PREFIX + grant.grantGeneration,
    label: "Hyperbrowser",
    kind: "http",
    enabled: true,
    url: HYPERBROWSER_MCP_URL,
    protocol: "mcp",
    state: "unchecked",
    operations: [],
  };
}

export function isHyperbrowserSafeAgentTool(name: string): boolean {
  return name === "search_web" || name === "crawl_website" || name === "extract_json_from_webpage" || name === "web_fetch";
}

const HYPERBROWSER_AGENT_FIELDS: Record<string, readonly string[]> = {
  search_web: ["query"],
  web_fetch: ["url"],
  crawl_website: ["url", "maxPages", "maxDepth"],
  extract_json_from_webpage: ["urls", "prompt", "maxUrls"],
};
const HYPERBROWSER_APPROVED_TASK_FIELDS = [
  "task", "startUrl", "returnScreenshot", "maxSteps", "includeSteps", "maxFailures",
] as const;

function publicHttpsUrl(value: unknown): boolean {
  if (typeof value !== "string" || value.length > 1500 || /\s/.test(value) || value.includes("\\")) return false;
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    // Automatic web reads are for named public internet sites only. Do not allow
    // loopback, link-local, private, single-label or literal-IP destinations.
    return url.protocol === "https:" && !url.username && !url.password &&
      hostname.includes(".") && !/^\d+(?:\.\d+){3}$/.test(hostname) &&
      !hostname.includes(":") &&
      ![".local", ".localhost", ".internal", ".test", ".invalid", ".example"].some((suffix) => hostname.endsWith(suffix));
  } catch { return false; }
}

export function safeHyperbrowserAgentArguments(name: string, args: Record<string, unknown>): { ok: true; args: Record<string, string | number | boolean> } | { ok: false; error: string } {
  const fail = (message: string) => ({ ok: false as const, error: message });
  const allowed = HYPERBROWSER_AGENT_FIELDS[name];
  if (!allowed) return fail("This Hyperbrowser operation requires owner approval and cannot run in the automatic read-only tool loop.");
  const unexpected = Object.keys(args).find((key) => !allowed.includes(key));
  if (unexpected) return fail("Unexpected Hyperbrowser argument. Interactive actions and unsupported options are refused.");
  if (name === "search_web") {
    if (typeof args.query !== "string" || !args.query.trim() || args.query.length > 500) return fail("Hyperbrowser web searches need a query of at most 500 characters.");
  }
  if (name === "web_fetch" && !publicHttpsUrl(args.url)) return fail("Automatic Hyperbrowser fetches are limited to public HTTPS URLs.");
  if (name === "crawl_website") {
    if (!publicHttpsUrl(args.url)) return fail("Automatic Hyperbrowser crawls are limited to public HTTPS URLs.");
    if (args.maxPages !== undefined && (!Number.isInteger(args.maxPages) || Number(args.maxPages) < 1 || Number(args.maxPages) > 10)) {
      return fail("Automatic Hyperbrowser crawls are limited to 10 pages.");
    }
    if (args.maxDepth !== undefined && (!Number.isInteger(args.maxDepth) || Number(args.maxDepth) < 1 || Number(args.maxDepth) > 3)) {
      return fail("Automatic Hyperbrowser crawls are limited to depth 3.");
    }
  }
  if (name === "extract_json_from_webpage") {
    if (typeof args.urls !== "string" || !publicHttpsUrl(args.urls)) return fail("Automatic Hyperbrowser extraction accepts one public HTTPS URL at a time.");
    if (typeof args.prompt !== "string" || !args.prompt.trim() || args.prompt.length > 1500) return fail("Hyperbrowser extraction prompts must be at most 1,500 characters.");
    if (args.maxUrls !== undefined && (!Number.isInteger(args.maxUrls) || Number(args.maxUrls) < 1 || Number(args.maxUrls) > 10)) {
      return fail("Automatic Hyperbrowser extraction is limited to 10 URLs.");
    }
  }
  // Enforce bounded defaults even when the model omits optional limits.
  const boundedArgs = { ...args };
  if (name === "crawl_website") {
    boundedArgs.maxPages ??= 10;
    boundedArgs.maxDepth ??= 3;
  }
  if (name === "extract_json_from_webpage") boundedArgs.maxUrls ??= 1;
  return { ok: true, args: boundedArgs as Record<string, string | number | boolean> };
}

export function safeHyperbrowserApprovedTaskArguments(
  name: string,
  args: Record<string, unknown>,
  availableFields: readonly string[] = HYPERBROWSER_APPROVED_TASK_FIELDS,
): { ok: true; args: Record<string, string | number | boolean> } | { ok: false; error: string } {
  const fail = (message: string) => ({ ok: false as const, error: message });
  if (name !== "run_browser_task") return safeHyperbrowserAgentArguments(name, args);
  const allowed: readonly string[] = HYPERBROWSER_APPROVED_TASK_FIELDS.filter((field) => availableFields.includes(field));
  const unexpected = Object.keys(args).find((key) => !allowed.includes(key));
  if (unexpected) return fail("Unexpected Hyperbrowser browser-task argument. Unsupported options are refused.");
  if (typeof args.task !== "string" || !args.task.trim() || args.task.length > 1_000) {
    return fail("An approved Hyperbrowser browser task needs a description of at most 1,000 characters.");
  }
  if (args.startUrl !== undefined && !publicHttpsUrl(args.startUrl)) {
    return fail("Approved Hyperbrowser browser tasks may start only at public HTTPS URLs.");
  }
  if (args.returnScreenshot !== undefined && typeof args.returnScreenshot !== "boolean") {
    return fail("The browser screenshot option must be true or false.");
  }
  if (args.includeSteps !== undefined && typeof args.includeSteps !== "boolean") {
    return fail("The browser step-history option must be true or false.");
  }
  if (args.maxSteps !== undefined && (!Number.isInteger(args.maxSteps) || Number(args.maxSteps) < 1 || Number(args.maxSteps) > 15)) {
    return fail("Approved Hyperbrowser browser tasks are limited to 15 steps.");
  }
  if (args.maxFailures !== undefined && (!Number.isInteger(args.maxFailures) || Number(args.maxFailures) < 1 || Number(args.maxFailures) > 5)) {
    return fail("Approved Hyperbrowser browser tasks are limited to five consecutive failures.");
  }
  const boundedArgs = { ...args };
  if (allowed.includes("maxSteps")) boundedArgs.maxSteps ??= 10;
  if (allowed.includes("maxFailures")) boundedArgs.maxFailures ??= 3;
  if (allowed.includes("returnScreenshot")) boundedArgs.returnScreenshot ??= true;
  if (allowed.includes("includeSteps")) boundedArgs.includeSteps ??= true;
  return { ok: true, args: boundedArgs as Record<string, string | number | boolean> };
}

/** Project only a small primitive schema surface into the automatic agent loop. */
export type HyperbrowserAgentInputSchema = {
  type: "object";
  properties: Record<string, {
    type: "string" | "integer";
    description?: string;
    enum?: Array<string | number>;
  }>;
  required: string[];
  additionalProperties: false;
};

export function hyperbrowserAgentInputSchema(name: string, input: unknown): HyperbrowserAgentInputSchema | undefined {
  const allowed = HYPERBROWSER_AGENT_FIELDS[name] ??
    (name === "run_browser_task" ? HYPERBROWSER_APPROVED_TASK_FIELDS : undefined);
  if (!allowed || !input || typeof input !== "object" ||
      (input as { type?: unknown }).type !== "object") return undefined;
  const schema = input as { properties?: Record<string, unknown>; required?: unknown };
  if (!schema.properties || typeof schema.properties !== "object") return undefined;
  const properties: HyperbrowserAgentInputSchema["properties"] = {};
  for (const key of allowed) {
    const raw = schema.properties[key];
    if (key === "urls" && name === "extract_json_from_webpage") {
      properties[key] = { type: "string", description: "One public HTTPS URL to extract structured data from." };
      continue;
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const property = raw as Record<string, unknown>;
    if (property.type !== "string" && property.type !== "integer") continue;
    const projected: HyperbrowserAgentInputSchema["properties"][string] = {
      type: property.type,
    };
    if (typeof property.description === "string") projected.description = property.description.slice(0, 160);
    if (Array.isArray(property.enum) && property.enum.length <= 20 &&
        property.enum.every((value) => typeof value === property.type)) {
      projected.enum = property.enum as Array<string | number>;
    }
    properties[key] = projected;
  }
  const required = Array.isArray(schema.required)
    ? schema.required.filter((value): value is string => typeof value === "string" && Object.hasOwn(properties, value))
    : [];
  return { type: "object", properties, required, additionalProperties: false };
}

export async function hyperbrowserMcpCredential(ownerId: string, row: RegistryRecord) {
  if (!row.id.startsWith(HYPERBROWSER_REGISTRY_PREFIX) || row.kind !== "http" ||
      row.protocol !== "mcp" || row.url !== HYPERBROWSER_MCP_URL || !row.enabled) {
    return { ok: false as const, error: "The saved Hyperbrowser MCP record is invalid or disabled." };
  }
  const { resolveOAuthAccessToken } = await import("./token-refresh.ts");
  const grant = await resolveOAuthAccessToken({ ownerId, connector: "hyperbrowser" });
  if (!grant.ok) return { ok: false as const, error: grant.error };
  if (row.id !== HYPERBROWSER_REGISTRY_PREFIX + grant.grant.grantGeneration) {
    return { ok: false as const, error: "The Hyperbrowser authorization changed. Refresh Connections before retrying." };
  }
  return { ok: true as const, token: grant.token };
}
