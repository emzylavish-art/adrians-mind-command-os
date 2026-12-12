import type { StoredConnection } from "./store.ts";
import type { RegistryRecord } from "../mcp/registry-store.ts";

export const HYPERBROWSER_MCP_URL = "https://mcp.hyperbrowser.ai/mcp/web";
export const HYPERBROWSER_OAUTH_ISSUER = "https://app.hyperbrowser.ai/oauth";
export const HYPERBROWSER_OAUTH_METADATA_URL = "https://app.hyperbrowser.ai/oauth/.well-known/oauth-authorization-server";
export const HYPERBROWSER_RESOURCE_METADATA_URL = "https://mcp.hyperbrowser.ai/.well-known/oauth-protected-resource/mcp/web";
export const HYPERBROWSER_REGISTRY_PREFIX = "oauth-hyperbrowser-";
const EXPECTED_AUTHORIZATION_ENDPOINT = "https://app.hyperbrowser.ai/oauth/authorize";
const EXPECTED_TOKEN_ENDPOINT = "https://app.hyperbrowser.ai/oauth/token";
const EXPECTED_REGISTRATION_ENDPOINT = "https://app.hyperbrowser.ai/oauth/reg";

type OAuthMetadata = {
  issuer?: string;
  authorization_endpoint?: string;
  token_endpoint?: string;
  registration_endpoint?: string;
};

export async function registerHyperbrowserOAuthClient(
  redirectUri: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const redirect = new URL(redirectUri);
  if (redirect.protocol !== "https:" && !(redirect.protocol === "http:" && ["localhost", "127.0.0.1"].includes(redirect.hostname))) {
    throw new Error("Hyperbrowser OAuth callback must use HTTPS.");
  }
  if (redirect.username || redirect.password || redirect.search || redirect.hash) {
    throw new Error("Hyperbrowser OAuth callback is invalid.");
  }
  const metadataResponse = await fetchImpl(HYPERBROWSER_OAUTH_METADATA_URL, {
    headers: { accept: "application/json" },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!metadataResponse.ok) throw new Error("Hyperbrowser OAuth metadata is unavailable.");
  const metadata = await metadataResponse.json() as OAuthMetadata;
  if (metadata.issuer !== HYPERBROWSER_OAUTH_ISSUER ||
      metadata.authorization_endpoint !== EXPECTED_AUTHORIZATION_ENDPOINT ||
      metadata.token_endpoint !== EXPECTED_TOKEN_ENDPOINT ||
      metadata.registration_endpoint !== EXPECTED_REGISTRATION_ENDPOINT) {
    throw new Error("Hyperbrowser OAuth metadata did not match its trusted issuer.");
  }
  const registered = await fetchImpl(EXPECTED_REGISTRATION_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({
      client_name: "Adrian's Mind OS",
      redirect_uris: [redirect.toString()],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      scope: "mcp:tools",
    }),
  });
  const response = await registered.json().catch(() => null) as { client_id?: unknown; token_endpoint_auth_method?: unknown } | null;
  if (!registered.ok || !response || typeof response.client_id !== "string" ||
      !response.client_id.trim() || response.client_id.length > 512 ||
      (response.token_endpoint_auth_method && response.token_endpoint_auth_method !== "none")) {
    throw new Error("Hyperbrowser did not register a public OAuth client. Nothing was connected.");
  }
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

export function safeHyperbrowserAgentArguments(name: string, args: Record<string, unknown>): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
  if (!isHyperbrowserSafeAgentTool(name)) {
    return { ok: false, error: "This Hyperbrowser operation requires owner approval and cannot run in the automatic read-only tool loop." };
  }
  if (name === "web_fetch" && args.actions !== undefined) {
    return { ok: false, error: "Interactive browser actions require explicit owner approval. Read-only page fetching is still available." };
  }
  if (name === "crawl_website") {
    const maxPages = args.maxPages;
    const maxDepth = args.maxDepth;
    if (typeof maxPages === "number" && (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 10)) {
      return { ok: false, error: "Automatic Hyperbrowser crawls are limited to 10 pages." };
    }
    if (typeof maxDepth === "number" && (!Number.isInteger(maxDepth) || maxDepth < 1 || maxDepth > 3)) {
      return { ok: false, error: "Automatic Hyperbrowser crawls are limited to depth 3." };
    }
  }
  if (name === "extract_json_from_webpage" && typeof args.maxUrls === "number" &&
      (!Number.isInteger(args.maxUrls) || args.maxUrls < 1 || args.maxUrls > 10)) {
    return { ok: false, error: "Automatic Hyperbrowser extraction is limited to 10 URLs." };
  }
  return { ok: true, args };
}

export function hyperbrowserAgentInputSchema(name: string, input: unknown): unknown {
  if (!isHyperbrowserSafeAgentTool(name) || !input || typeof input !== "object" ||
      (input as { type?: unknown }).type !== "object") return undefined;
  const schema = input as { properties?: Record<string, unknown>; required?: unknown; [key: string]: unknown };
  if (!schema.properties || typeof schema.properties !== "object") return schema;
  const properties = { ...schema.properties };
  const removed = new Set<string>();
  if (name === "web_fetch") {
    delete properties.actions;
    removed.add("actions");
  }
  if (name === "extract_json_from_webpage") {
    // The upstream endpoint accepts either one URL string or a string array.
    // The agent adapter deliberately exposes only the single-URL form.
    if (Object.hasOwn(properties, "urls")) {
      properties.urls = { type: "string", description: "One HTTPS URL to extract structured data from." };
    }
    // JSON Schema payloads can be deeply nested; do not expose those in the bounded text tool loop.
    delete properties.schema;
    removed.add("schema");
  }
  const required = Array.isArray(schema.required)
    ? schema.required.filter((value) => !removed.has(String(value)))
    : schema.required;
  return { ...schema, properties, ...(required ? { required } : {}) };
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
