/**
 * Custom MCP and custom HTTP connections stored in the shared MCP registry.
 * Bearer tokens are sealed with CONNECTOR_TOKEN_SECRET before a database write.
 * model.generate is refused. Gmail OAuth is not started here.
 */
import { createHash, randomUUID } from "node:crypto";
import { haltIsOn } from "./halt.server.ts";
import { reviewCustomConnectionInput } from "./custom-connection-input.ts";
import { connectionRevision, toolDefinitionFingerprint } from "./mcp/approval-snapshot.ts";
import {
  isLocalHostname,
  isPrivateAddressLiteral,
  pinnedHttpFetch,
  resolveAndPinMcpHostname,
  type DnsLookupFn,
} from "./mcp/http-dns-pin.ts";
import { loadRegistry, saveRegistry, type RegistryDb, type RegistryRecord } from "./mcp/registry-store.ts";
import type { McpCallRpc, McpCallTransport } from "./mcp/call-contract.ts";
import { safeReason, mcpRpcFromResult } from "./mcp/call-contract.ts";
import { readCappedBody } from "./mcp/http-body.ts";
import { circuitDecision, sharedIntegrationCircuits, type CircuitRegistry } from "./integration-resilience.ts";

export type ArgType = "string" | "boolean" | "integer";

export type OperationProperty = {
  type: ArgType;
  description?: string;
  enum?: (string | number | boolean)[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
};
export type OperationSchema = {
  type: "object";
  properties: Record<string, OperationProperty>;
  required: string[];
};

export type PublicOperation = {
  name: string;
  description: string;
  inputSchema: OperationSchema | null;
  compatible: boolean;
  /** Full advertised definition, including constraints not represented in the form. */
  definitionFingerprint?: string;
  annotations?: { readOnlyHint?: boolean };
  revision?: string;
  definitionRevision?: string;
};

export type ConnectionState = "unchecked" | "ready" | "unauthorized" | "missing_config" | "incompatible" | "failed";

export type PublicConnection = {
  revision?: string;
  enabled?: boolean;
  id: string;
  label: string;
  kind: "mcp" | "http";
  host: string;
  method: "GET" | "POST" | "MCP";
  auth: "none" | "bearer";
  hasToken: boolean;
  state: ConnectionState;
  operations: PublicOperation[];
  error: string;
  discoveryStatus?: CallStatus;
  capabilityRevision?: string;
};

export type CallStatus = "ok" | "error" | "unauthorized" | "missing_config" | "incompatible" | "definition_changed" | "timeout";

export type ConnectionDb = RegistryDb;

type FetchLike = (url: string, init?: RequestInit) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text: () => Promise<string>;
}>;

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

function toPublic(server: RegistryRecord): PublicConnection | null {
  if (!server.url || server.kind === "builtin" || server.kind === "command") return null;
  const kind = server.protocol === "http" ? "http" : "mcp";
  const operations = Array.isArray(server.operations) ? server.operations as PublicOperation[] : [];
  const needsDiscovery = kind === "mcp" && operations.some((operation) => operation.compatible && !operation.definitionFingerprint);
  return {
    enabled: server.enabled,
    revision: connectionRevision(server),
    id: server.id,
    label: server.label,
    kind,
    host: hostOf(server.url),
    method: kind === "http" ? (server.httpMethod === "POST" ? "POST" : "GET") : "MCP",
    auth: server.token || server.tokenEnc || server.id.startsWith("oauth-hyperbrowser-") ? "bearer" : "none",
    // Hyperbrowser credentials are stored in the OAuth grant, not duplicated into the generic MCP registry.
    hasToken: Boolean(server.token || server.tokenEnc || server.id.startsWith("oauth-hyperbrowser-")),
    state: ["failed", "unauthorized", "missing_config"].includes(String(server.state))
      ? server.state as ConnectionState
      : needsDiscovery ? "unchecked" : (server.state as ConnectionState) || "unchecked",
    operations,
    error: server.secretUnreadable ? "The saved credential cannot be decrypted. Nothing was called." :
      ["failed", "unauthorized", "missing_config"].includes(String(server.state)) ? server.error ?? "" :
      needsDiscovery ? "Refresh tools to review the current full definitions before calling this connection." : server.error ?? "",
  };
}

export async function listCustomConnections(db: ConnectionDb | null, userId: string): Promise<PublicConnection[]> {
  const loaded = await loadRegistry(userId, db);
  return loaded.servers.map(toPublic).filter((row): row is PublicConnection => Boolean(row));
}

export function endpointProblem(value: string): { ok: true; url: string; host: string } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    return { ok: false, error: "That is not a URL. Nothing was saved." };
  }
  if (parsed.username || parsed.password) return { ok: false, error: "Put the secret in the token field, not the URL. Nothing was saved." };
  const host = parsed.hostname.toLowerCase();
  const local = isLocalHostname(host);
  if (!(parsed.protocol === "https:" || (parsed.protocol === "http:" && local))) {
    return { ok: false, error: "Only https, or http on localhost, can be saved. Nothing was saved." };
  }
  if (!local && (isPrivateAddressLiteral(host) || host === "metadata.google.internal" || host.endsWith(".internal"))) {
    return { ok: false, error: "Private, link-local and metadata hosts are refused. Nothing was saved." };
  }
  return { ok: true, url: parsed.toString(), host: parsed.host };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value as Record<string, unknown>).filter(([, value]) => value !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${JSON.stringify(key)}:${canonical((key === "required" || key === "enum") && Array.isArray(value) ? [...value].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) : value)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

export function connectionCapabilityRevision(row: Pick<RegistryRecord, "id" | "url" | "enabled" | "operations">): string {
  return createHash("sha256").update(JSON.stringify(canonical([row.id, row.url, row.enabled, row.operations ?? []]))).digest("hex");
}

export function operationRevision(operation: Pick<PublicOperation, "name" | "description" | "inputSchema">): string {
  return createHash("sha256").update(canonical({ name: operation.name, description: operation.description, inputSchema: operation.inputSchema })).digest("hex");
}

/** Patterns outside this deliberately bounded, single-atom subset are incompatible. */
function supportedPattern(pattern: string): boolean {
  return pattern.length <= 160 && /^\^?(?:\[(?:\\.|[^\]\\])+\]|[A-Za-z0-9 _-])(?:[+*?]|\{[0-9]{1,3}(?:,[0-9]{0,3})?\})?\$?$/.test(pattern);
}

export function readOperationSchema(input: unknown): OperationSchema | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const schema = input as Record<string, unknown>;
  if (schema.type !== "object" || !schema.properties || typeof schema.properties !== "object" || Array.isArray(schema.properties)) return null;
  const rootKeys = new Set(["type", "properties", "required", "additionalProperties", "description", "title", "$schema", "$id"]);
  if (Object.keys(schema).some((key) => !rootKeys.has(key)) || (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== "boolean")) return null;
  const properties: OperationSchema["properties"] = Object.create(null);
  const fields = Object.entries(schema.properties);
  if (fields.length > 12) return null;
  const keys = new Set(["type", "description", "title", "default", "examples", "enum", "minimum", "maximum", "minLength", "maxLength", "pattern"]);
  for (const [key, raw] of fields) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(key) || ["__proto__", "constructor", "prototype"].includes(key) || !raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const prop = raw as Record<string, unknown>;
    if (Object.keys(prop).some((key) => !keys.has(key))) return null;
    const type = prop.type;
    if (type !== "string" && type !== "boolean" && type !== "integer") return null;
    const spec: OperationProperty = { type };
    if (typeof prop.description === "string") spec.description = prop.description.slice(0, 160);
    if (prop.enum !== undefined) {
      if (!Array.isArray(prop.enum) || !prop.enum.length || prop.enum.length > 50 || prop.enum.some((value) => type === "integer" ? !Number.isSafeInteger(value) : typeof value !== type || (typeof value === "string" && value.length > 500))) return null;
      spec.enum = prop.enum as (string | number | boolean)[];
    }
    for (const bound of ["minimum", "maximum", "minLength", "maxLength"] as const) {
      if (prop[bound] === undefined) continue;
      const value = prop[bound];
      if (typeof value !== "number" || !Number.isFinite(value)) return null;
      if (bound === "minimum" || bound === "maximum") { if (type !== "integer") return null; }
      else if (type !== "string" || !Number.isSafeInteger(value) || value < 0) return null;
      spec[bound] = value;
    }
    if ((spec.minimum !== undefined && spec.maximum !== undefined && spec.minimum > spec.maximum) || (spec.minLength !== undefined && spec.maxLength !== undefined && spec.minLength > spec.maxLength)) return null;
    if (prop.pattern !== undefined) {
      if (type !== "string" || typeof prop.pattern !== "string" || !supportedPattern(prop.pattern)) return null;
      try { new RegExp(prop.pattern, "u"); } catch { return null; }
      spec.pattern = prop.pattern;
    }
    properties[key] = spec;
  }
  if (schema.required !== undefined && (!Array.isArray(schema.required) || schema.required.some((item) => typeof item !== "string" || !Object.hasOwn(properties, item)))) return null;
  const required = Array.isArray(schema.required) ? [...new Set(schema.required as string[])].sort() : [];
  return { type: "object", properties, required };
}

export function validateArgs(schema: OperationSchema, args: Record<string, unknown>): { ok: true; args: Record<string, string | number | boolean> } | { ok: false; error: string } {
  const unexpected = Object.keys(args).filter((key) => !Object.hasOwn(schema.properties, key));
  if (unexpected.length) return { ok: false, error: `Unexpected argument ${unexpected[0]}. Nothing was called.` };
  const out: Record<string, string | number | boolean> = {};
  for (const [key, spec] of Object.entries(schema.properties)) {
    const value = args[key];
    const fail = (detail: string) => ({ ok: false as const, error: `${key} ${detail}. Nothing was called.` });
    if (value == null) {
      if (schema.required.includes(key)) return { ok: false, error: `Missing ${key}. Nothing was called.` };
      continue;
    }
    if (spec.type === "string") {
      if (typeof value !== "string") return fail("must be a string");
      if ([...value].length > 500) return fail("exceeds 500 characters");
      if (spec.minLength !== undefined && [...value].length < spec.minLength) return fail(`needs at least ${spec.minLength} characters`);
      if (spec.maxLength !== undefined && [...value].length > spec.maxLength) return fail(`exceeds ${spec.maxLength} characters`);
      if (spec.pattern && !new RegExp(spec.pattern, "u").test(value)) return fail("does not match the advertised pattern");
    } else if (spec.type === "boolean") {
      if (typeof value !== "boolean") return fail("must be boolean");
    } else {
      if (!Number.isSafeInteger(value)) return fail("must be an integer within the supported range");
      if (spec.minimum !== undefined && (value as number) < spec.minimum) return fail(`must be at least ${spec.minimum}`);
      if (spec.maximum !== undefined && (value as number) > spec.maximum) return fail(`must be at most ${spec.maximum}`);
    }
    if (spec.enum && !spec.enum.includes(value as string | number | boolean)) return fail("must be one of the advertised choices");
    out[key] = value as string | number | boolean;
  }
  return { ok: true, args: out };
}

function redact(text: string, token: string): string {
  return token ? text.split(token).join("[redacted]") : text;
}

const HTTP_TIMEOUT_MS = 15_000;
const HTTP_MAX_BYTES = 1_000_000;
export const MCP_DISCOVERY_MAX_TOOLS=4096;
export const MCP_DISCOVERY_MAX_PAGES=128;
const MCP_DISCOVERY_DEADLINE_MS=25000;

async function send(url: string, init: RequestInit, deps: { fetch?: FetchLike; lookup?: DnsLookupFn; timeoutMs?: number; maxBytes?: number; signal?: AbortSignal; onDispatch?: () => void; authorizeDispatch?: () => Promise<boolean>; isStopped?: () => boolean | Promise<boolean> }, token: string): Promise<{ ok: true; status: number; text: string; sessionId: string | null } | { ok: false; status: CallStatus; httpStatus: number; error: string; retryAfterHeader?: string | null; callerAborted?: boolean }> {
  const checked = endpointProblem(url);
  if (!checked.ok) return { ok: false, status: "incompatible", httpStatus: 0, error: checked.error };
  const parsed = new URL(checked.url);
  const timeoutMs = deps.timeoutMs ?? HTTP_TIMEOUT_MS;
  const maxBytes = deps.maxBytes ?? HTTP_MAX_BYTES;
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new Error("timeout"));
    }, timeoutMs);
  });
  const signal=deps.signal?AbortSignal.any([deps.signal,controller.signal]):controller.signal;
  const timed = { ...init, redirect: "manual" as const, signal };
  const fail = (status: CallStatus, error: string, httpStatus = 0, retryAfterHeader: string | null = null, callerAborted = false) => ({ ok: false as const, status, httpStatus, error, retryAfterHeader, ...(callerAborted ? { callerAborted: true } : {}) });
  const operation = async () => {
    let response: Awaited<ReturnType<FetchLike>>;
    signal.throwIfAborted();
    if (!isLocalHostname(parsed.hostname)) {
      const pin = await resolveAndPinMcpHostname(parsed.hostname, deps.lookup);
      signal.throwIfAborted();
      if (!pin.ok) return fail("error", `${pin.error} Nothing was called.`);
      if (deps.authorizeDispatch && !await deps.authorizeDispatch()) return fail("incompatible", deps.isStopped && await deps.isStopped() ? "Emergency stop is on. No MCP tool was called." : "The connection or access changed. No further request was sent.");
      signal.throwIfAborted();
      // A local dispatch callback failure before any request leaves this
      // process is not an upstream outage: refuse locally as incompatible.
      try { deps.onDispatch?.(); }
      catch { return fail("incompatible", "The call dispatch could not be recorded locally. Nothing was called."); }
      response = deps.fetch
        ? await deps.fetch(checked.url, timed)
        : await pinnedHttpFetch(parsed, pin.pinnedAddress, pin.hostname, timed);
    } else {
      const fetchImpl = deps.fetch ?? (globalThis.fetch as FetchLike);
      if (deps.authorizeDispatch && !await deps.authorizeDispatch()) return fail("incompatible", deps.isStopped && await deps.isStopped() ? "Emergency stop is on. No MCP tool was called." : "The connection or access changed. No further request was sent.");
      signal.throwIfAborted();
      // A local dispatch callback failure before any request leaves this
      // process is not an upstream outage: refuse locally as incompatible.
      try { deps.onDispatch?.(); }
      catch { return fail("incompatible", "The call dispatch could not be recorded locally. Nothing was called."); }
      response = await fetchImpl(checked.url, timed);
    }
    signal.throwIfAborted();
    if (response.status === 401 || response.status === 403) return fail("unauthorized", `The server returned ${response.status}. Nothing was accepted.`, response.status);
    if (response.status >= 300 && response.status < 400) return fail("error", "Redirects are not followed. Nothing was called.", response.status);
    if (!response.ok) return fail("error", `The server returned ${response.status}. Nothing was called.`, response.status, response.status === 429 ? response.headers?.get?.("retry-after") ?? null : null);
    const body = await readCappedBody(response, maxBytes, { signal });
    signal.throwIfAborted();
    if (!body.ok) {
      controller.abort();
      return fail("error", `The response was larger than ${maxBytes} bytes and was dropped. Nothing was retried.`, response.status);
    }
    const text = redact(body.text, token);
    return { ok: true as const, status: response.status, text, sessionId: response.headers.get("mcp-session-id") };
  };
  try {
    return await Promise.race([operation(), deadline]);
  } catch {
    if (timedOut) return fail("timeout", "The server did not answer in time. Nothing was retried.");
    // The caller (not our own timeout) ended the request: no upstream answer
    // was ever received, but this says nothing about the destination's health.
    if (deps.signal?.aborted && !(deps.signal.reason instanceof Error && deps.signal.reason.name === "TimeoutError")) {
      return fail("error", "The server could not be reached.", 0, null, true);
    }
    return fail("error", "The server could not be reached.");
  } finally {
    clearTimeout(timer);
    deadline.catch(() => undefined);
  }
}

function rpcEnvelope(text: string): { result?: unknown; error?: string } {
  const chunks = text.includes("data:") ? text.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()) : [text.trim()];
  for (const chunk of chunks) {
    if (!chunk || chunk === "[DONE]") continue;
    try {
      const parsed = JSON.parse(chunk) as { result?: unknown; error?: { message?: string } };
      if (parsed.error) return { error: parsed.error.message || "The MCP server returned an error." };
      if ("result" in parsed) return { result: parsed.result };
    } catch {
      /* ignore non-json */
    }
  }
  return { error: "The MCP server did not return a JSON-RPC result." };
}

function rpcFromResult(result: unknown, token: string): McpCallRpc {
  return mcpRpcFromResult(result, token);
}

function initialized(text: string): boolean {
  const envelope = rpcEnvelope(text);
  return !envelope.error && Boolean(envelope.result) && typeof envelope.result === "object" && !Array.isArray(envelope.result);
}

function operationFromTool(tool: { name?: unknown; description?: unknown; inputSchema?: unknown; annotations?: { readOnlyHint?: unknown } }, sourceTool = tool): PublicOperation | null {
  if (typeof tool.name !== "string" || !tool.name.trim() || tool.name.toLowerCase() === "model.generate") return null;
  if (tool.name.length > 80) return null;
  const schema = readOperationSchema(tool.inputSchema);
  return {
    name: tool.name,
    definitionFingerprint: toolDefinitionFingerprint(sourceTool),
    description: typeof tool.description === "string" ? tool.description.slice(0, 180) : "",
    inputSchema: schema,
    ...(typeof tool.annotations?.readOnlyHint === "boolean" ? { annotations: { readOnlyHint: tool.annotations.readOnlyHint } } : {}),
    compatible: Boolean(schema),
    revision: createHash("sha256").update(canonical(sourceTool)).digest("hex"),
  };
}

async function writeRow(db: ConnectionDb | null, userId: string, row: RegistryRecord): Promise<{ ok: true } | { ok: false; error: string }> {
  const loaded = await loadRegistry(userId, db);
  const servers = loaded.servers.filter((server) => server.id !== row.id);
  servers.push(row);
  const saved = await saveRegistry(userId, servers, db);
  return saved.ok ? { ok: true } : { ok: false, error: saved.error };
}

export async function saveCustomConnection(db: ConnectionDb | null, userId: string, input: {
  label: string;
  kind: "mcp" | "http";
  url: string;
  method?: "GET" | "POST";
  auth?: "none" | "bearer";
  token?: string;
  fields?: string[];
}, deps: { fetch?: FetchLike; lookup?: DnsLookupFn; isHalted?: (owner: string) => boolean | Promise<boolean> } = {}): Promise<{ ok: true; connection: PublicConnection } | { ok: false; error: string; code?: "missing_config" }> {
  const checked = endpointProblem(input.url);
  if (!checked.ok) return checked;
  const label = input.label.trim().slice(0, 80) || checked.host;
  const reviewed = reviewCustomConnectionInput(input);
  if (!reviewed.ok) return reviewed;
  const { token, fields } = reviewed;
  const method = input.kind === "http" ? (input.method === "POST" ? "POST" : "GET") : "MCP";
  const httpSchema: OperationSchema = {
    type: "object",
    properties: Object.fromEntries(fields.map((field) => [field, { type: "string" as const }])),
    required: fields,
  };
  const row: RegistryRecord = {
    id: randomUUID(),
    label,
    kind: "http",
    enabled: true,
    url: checked.url,
    protocol: input.kind === "http" ? "http" : "mcp",
    httpMethod: method === "POST" ? "POST" : method === "GET" ? "GET" : undefined,
    token: token || undefined,
    state: "unchecked",
    error: "",
    operations: input.kind === "http" ? [{ name: "request", description: `${method} ${checked.host}`, inputSchema: httpSchema, compatible: true }] : [],
  };
  const saved = await writeRow(db, userId, row);
  if (!saved.ok) return { ok: false, code: "missing_config", error: saved.error };
  if (input.kind === "mcp") return { ok: true, connection: await refreshMcp(db, userId, row.id, deps) };
  // A saved HTTP configuration has not performed a request. Only a successful call may mark it ready.
  const listed = await listCustomConnections(db, userId);
  return { ok: true, connection: listed.find((item) => item.id === row.id) ?? toPublic({ ...row, token: undefined, tokenEnc: token ? "sealed" : undefined })! };
}

async function publishDiscovery(db: ConnectionDb | null, owner: string, previous: RegistryRecord, next: RegistryRecord): Promise<boolean> {
  if (db) {
    const changed = await db.query("UPDATE mind_mcp_registry SET record = record || $3::jsonb WHERE user_id=$1 AND id=$2 AND record->>'url'=$4 AND record->>'tokenEnc' IS NOT DISTINCT FROM $5 AND record->'operations' IS NOT DISTINCT FROM $6::jsonb AND record->>'state' IS NOT DISTINCT FROM $7 AND record->>'enabled'='true' AND record->>'deleted' IS DISTINCT FROM 'true' RETURNING id",
      [owner, previous.id, JSON.stringify({ operations: next.operations, state: next.state, error: next.error }), previous.url, previous.tokenEnc ?? null, previous.operations === undefined ? null : JSON.stringify(previous.operations), previous.state ?? null]);
    return changed.length === 1;
  }
  const latest = (await loadRegistry(owner, db)).servers.find(item => item.id === previous.id);
  if (!latest?.enabled || connectionRevision(latest) !== connectionRevision(previous)) return false;
  return (await writeRow(db, owner, { ...latest, operations: next.operations, state: next.state, error: next.error })).ok;
}

type McpRefreshDeps = {
  fetch?: FetchLike;
  lookup?: DnsLookupFn;
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
  isHalted?: (owner: string) => boolean | Promise<boolean>;
  circuits?: CircuitRegistry;
  circuitKey?: string;
  now?: () => number;
  /** Internal: marks the admitted breaker settled so an outer catch cannot overwrite it. */
  onSettle?: () => void;
};

type McpRefreshBackoff = { failures: number; retryAt: number };
const MCP_REFRESH_BACKOFF_BASE_MS = 2_000;
const MCP_REFRESH_BACKOFF_MAX_MS = 60_000;
const mcpRefreshFlights = new Map<string, Promise<PublicConnection>>();
const mcpRefreshBackoff = new Map<string, McpRefreshBackoff>();

/** Test isolation only. Production refresh state is process-local and self-expiring. */
export function resetMcpRefreshProtectionForTests(): void {
  mcpRefreshFlights.clear();
  mcpRefreshBackoff.clear();
}

export async function refreshMcp(
  db: ConnectionDb | null,
  userId: string,
  id: string,
  deps: McpRefreshDeps = {},
): Promise<PublicConnection> {
  const loaded = await loadRegistry(userId, db);
  const row = loaded.servers.find((item) => item.id === id);
  if (!row?.url) return { id, label: "", kind: "mcp", host: "", method: "MCP", auth: "none", hasToken: false, state: "failed", operations: [], error: "That connection is not saved." };
  if (!row.enabled) return { ...toPublic(row)!, error: "This connection is disabled. No tools were refreshed." };

  const revision = connectionRevision(row);
  const key = userId + "\u0000" + id + "\u0000" + revision;
  const now = deps.now?.() ?? Date.now();
  // When a caller provides a CircuitRegistry, it owns retry/cooldown gating.
  const cooldown = deps.circuits ? undefined : mcpRefreshBackoff.get(key);
  if (cooldown && now < cooldown.retryAt) {
    const seconds = Math.max(1, Math.ceil((cooldown.retryAt - now) / 1000));
    return {
      ...toPublic(row)!,
      state: "failed",
      error: "MCP discovery is in a recovery cooldown for " + seconds + "s. Existing capability definitions were preserved; no network request was sent.",
    };
  }

  const shareFlight = !deps.signal && !deps.circuits;
  const existing = shareFlight ? mcpRefreshFlights.get(key) : undefined;
  if (existing) return existing;

  const pending = refreshMcpOnce(db, userId, id, {
    fetch: deps.fetch,
    lookup: deps.lookup,
    timeoutMs: deps.timeoutMs,
    maxBytes: deps.maxBytes,
    signal: deps.signal,
    isHalted: deps.isHalted,
    circuits: deps.circuits,
    circuitKey: deps.circuitKey,
    now: deps.now,
  });
  if (shareFlight) mcpRefreshFlights.set(key, pending);

  try {
    let result: PublicConnection;
    try {
      result = await pending;
    } catch {
      result = {
        ...toPublic(row)!,
        state: "failed",
        error: "MCP discovery failed unexpectedly. Existing capability definitions were preserved.",
      };
    }

    let shouldThrottle = !deps.circuits && !deps.signal?.aborted;
    if (shouldThrottle && deps.isHalted) {
      try {
        if (await deps.isHalted(userId)) shouldThrottle = false;
      } catch {
        shouldThrottle = false;
      }
    }
    if (shouldThrottle) {
      if (result.state === "ready" || result.state === "incompatible") {
        mcpRefreshBackoff.delete(key);
      } else {
        const failures = Math.min((mcpRefreshBackoff.get(key)?.failures ?? 0) + 1, 6);
        const delay = Math.min(MCP_REFRESH_BACKOFF_MAX_MS, MCP_REFRESH_BACKOFF_BASE_MS * (2 ** (failures - 1)));
        mcpRefreshBackoff.set(key, { failures, retryAt: (deps.now?.() ?? Date.now()) + delay });
      }
      if (mcpRefreshBackoff.size > 500) {
        const oldest = mcpRefreshBackoff.keys().next().value;
        if (oldest) mcpRefreshBackoff.delete(oldest);
      }
    }
    return result;
  } finally {
    if (shareFlight && mcpRefreshFlights.get(key) === pending) mcpRefreshFlights.delete(key);
  }
}

async function refreshMcpOnce(db: ConnectionDb | null, userId: string, id: string, deps: McpRefreshDeps): Promise<PublicConnection> {
  const deadline=AbortSignal.timeout(MCP_DISCOVERY_DEADLINE_MS);
  deps={...deps,signal:deps.signal?AbortSignal.any([deps.signal,deadline]):deadline};
  const loaded = await loadRegistry(userId, db);
  const row = loaded.servers.find((item) => item.id === id);
  if (!row?.url) return { id, label: "", kind: "mcp", host: "", method: "MCP", auth: "none", hasToken: false, state: "failed", operations: [], error: "That connection is not saved." };
  if (!row.enabled) return { ...toPublic(row)!, error: "This connection is disabled. No tools were refreshed." };
  const circuitKey = deps.circuitKey ?? ("mcp:" + row.id);
  if (deps.circuits) {
    const decision = circuitDecision(deps.circuits.snapshot(circuitKey), circuitKey, { now: deps.now });
    if (!decision.allowed) {
      return { ...toPublic(row)!, state: "failed", error: "This server is paused after repeated upstream failures. No tools were refreshed. Try again explicitly after " + decision.retryAt + "." };
    }
    deps.circuits.admit(circuitKey);
  }
  let settled = false;
  const settle = () => {
    // Only settle once: a failure recorded inside the admitted section (e.g. a
    // real 503/transport outage) must not be wiped by a later local bookkeeping
    // throw on its way out.
    if (settled) return;
    settled = true;
    deps.circuits?.success(circuitKey);
  };
  try {
    return await refreshMcpAdmitted(db, userId, id, { ...deps, onSettle: () => { settled = true; } }, row, circuitKey);
  } catch (error) {
    // Every transport/HTTP outcome is handled inside; a throw that escapes the
    // admitted section after no settlement is a local bookkeeping failure.
    settle();
    throw error;
  }
}

async function refreshMcpAdmitted(
  db: ConnectionDb | null,
  userId: string,
  id: string,
  deps: McpRefreshDeps,
  row: RegistryRecord,
  circuitKey: string,
): Promise<PublicConnection> {
  // Track every breaker settlement so the outer catch knows this attempt
  // already recorded its outcome and must not overwrite it with a success.
  if (deps.circuits) {
    const registry = deps.circuits;
    deps = {
      ...deps,
      circuits: new Proxy(registry, {
        get(target, property, receiver) {
          if (property === "success" || property === "failure") {
            return (...args: unknown[]) => {
              deps.onSettle?.();
              return (target as unknown as Record<string, (...a: unknown[]) => unknown>)[property as string](...args);
            };
          }
          const value = Reflect.get(target, property, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
    };
  }
  const url = row.url;
  if (!url) {
    deps.circuits?.success(circuitKey);
    return { ...toPublic(row)!, error: "That connection has no endpoint. No tools were refreshed." };
  }
  const revision = connectionRevision(row);
  const stillCurrent = async () => {
    try {
      if (deps.signal?.aborted || (deps.isHalted && await deps.isHalted(userId))) return false;
      const latest = (await loadRegistry(userId, db)).servers.find(item => item.id === id);
      return Boolean(!deps.signal?.aborted && latest?.enabled && connectionRevision(latest) === revision);
    } catch { return false; }
  };
  const dispatchDeps = {...deps, authorizeDispatch: stillCurrent};
  const publish = async (next: RegistryRecord, discoveryStatus?: CallStatus) => await stillCurrent() && await publishDiscovery(db, userId, row, next) ? { ...toPublic(next)!, ...(discoveryStatus ? { discoveryStatus } : {}) }
    : { ...toPublic(row)!, state: "failed" as const, operations: [], error: "The connection or access changed during discovery. Refresh its current state." };
  const fail = (state: ConnectionState, error: string, status?: CallStatus, upstream?: { httpStatus?: number; retryAfterHeader?: string | null; callerAborted?: boolean }) => {
    // Only transport/server failures count toward the circuit; a schema
    // problem (incompatible), auth refusal or caller-initiated abort is not an
    // upstream outage. Forward the real upstream HTTP status and (on 429)
    // Retry-After when the failing transport result carries them.
    if (deps.circuits && state === "failed" && status !== "incompatible" && upstream?.callerAborted !== true) {
      // 0 means no HTTP response at all (transport failure), which must record
      // status:null rather than status:0 so the breaker counts it as an outage.
      const httpStatus = typeof upstream?.httpStatus === "number" && upstream.httpStatus > 0 ? upstream.httpStatus : null;
      if (httpStatus === null || httpStatus === 429 || httpStatus === 408 || httpStatus >= 500) {
        deps.circuits.failure(circuitKey, {
          status: httpStatus,
          retryAfterHeader: httpStatus === 429 ? upstream?.retryAfterHeader ?? null : null,
        });
      } else {
        // A non-retryable refusal (401/403/404/422) means the server answered.
        deps.circuits.success(circuitKey);
      }
    } else if (deps.circuits) {
      // A local credential guard never reached the server: release any trial lease.
      deps.circuits.success(circuitKey);
    }
    return publish({ ...row, state, error }, status);
  };
  const credential = row.id.startsWith("oauth-hyperbrowser-")
    ? await (await import("./connectors/hyperbrowser-mcp.ts")).hyperbrowserMcpCredential(userId, row)
    : row.id.startsWith("oauth-vercel-")
      ? await (await import("./connectors/vercel-mcp.ts")).vercelMcpCredential(userId, row)
      : { ok: true as const, token: row.token ?? "" };
  if (!credential.ok) return fail("unauthorized", credential.error, "unauthorized");
  const token = credential.token;
  const opened = await send(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "adrians-mind", version: "1" } } }),
  }, dispatchDeps, token);
  if (!opened.ok) {
    if (deps.circuits) {
      if (opened.callerAborted === true || opened.status === "unauthorized" || opened.status === "incompatible") {
        // A caller-initiated abort, a 401/403 refusal or a local policy/authorization
        // guard: release any trial lease.
        deps.circuits.success(circuitKey);
      } else {
        // httpStatus 0 means no HTTP answer (unreachable host, timeout or a local
        // pin/authorization refusal); only a 3xx/5xx/429/408 reply is an outage.
        const openedStatus = opened.httpStatus > 0 ? opened.httpStatus : null;
        if (openedStatus === null || openedStatus === 429 || openedStatus === 408 || openedStatus >= 500) {
          deps.circuits.failure(circuitKey, { status: openedStatus, retryAfterHeader: openedStatus === 429 ? opened.retryAfterHeader ?? null : null });
        } else {
          deps.circuits.success(circuitKey);
        }
      }
    }
    return publish({ ...row, state: opened.status === "unauthorized" ? "unauthorized" : "failed", error: opened.error }, opened.status);
  }
  if (!initialized(opened.text) && !opened.sessionId) {
    // The server answered HTTP with a JSON-RPC error reply: it is reachable, so
    // close the breaker rather than recording a failure for a live server.
    if (rpcEnvelope(opened.text).error) {
      if (deps.circuits) deps.circuits.success(circuitKey);
      return publish({ ...row, state: "failed", error: "The MCP initialize handshake failed. The connection is not connected." });
    }
    // The server answered HTTP 2xx without a usable initialize result: a shape
    // defect, not an outage, so release the half-open lease before failing.
    if (deps.circuits) deps.circuits.success(circuitKey);
    return publish({ ...row, state: "failed", error: "The MCP initialize handshake failed. The connection is not connected." });
  }
  const meta = rpcEnvelope(opened.text).result;
  const version = meta && typeof meta === "object" && typeof (meta as { protocolVersion?: unknown }).protocolVersion === "string"
    ? (meta as { protocolVersion: string }).protocolVersion : "2024-11-05";
  const protocolHeaders: Record<string, string> = {};
  if (opened.sessionId) {
    protocolHeaders["mcp-session-id"] = opened.sessionId;
    protocolHeaders["mcp-protocol-version"] = version;
  }
  if (opened.sessionId) {
    const notified = await send(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...protocolHeaders, ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    }, dispatchDeps, token);
    if (!notified.ok) return fail("failed", notified.error, notified.status, { httpStatus: notified.httpStatus, retryAfterHeader: notified.retryAfterHeader ?? null, callerAborted: notified.callerAborted === true });
  }
  const operations: PublicOperation[] = [];
  const names=new Set<string>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const listed = await send(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...protocolHeaders, ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2 + cursors.size, method: "tools/list", params: cursor ? { cursor } : {} }),
    }, dispatchDeps, token);
    if (!listed.ok) {
      if (deps.circuits) {
        if (listed.callerAborted === true || listed.status === "unauthorized" || listed.status === "incompatible") {
          // A caller-initiated abort, a 401/403 refusal or a local policy/authorization
          // guard: release any trial lease.
          deps.circuits.success(circuitKey);
        } else {
          const listedStatus = listed.httpStatus > 0 ? listed.httpStatus : null;
          if (listedStatus === null || listedStatus === 429 || listedStatus === 408 || listedStatus >= 500) {
            deps.circuits.failure(circuitKey, { status: listedStatus, retryAfterHeader: listedStatus === 429 ? listed.retryAfterHeader ?? null : null });
          } else {
            deps.circuits.success(circuitKey);
          }
        }
      }
      return publish({ ...row, state: listed.status === "unauthorized" ? "unauthorized" : "failed", error: listed.error }, listed.status);
    }
    const envelope = rpcEnvelope(listed.text);
    const data = envelope.result as { tools?: Parameters<typeof operationFromTool>[0][]; nextCursor?: unknown } | undefined;
    if (!Array.isArray(data?.tools)) {
      // A JSON-RPC error reply is a live server answer, not an outage: close the
      // breaker instead of recording a failure that would hold a half-open lease.
      if (envelope.error) {
        if (deps.circuits) deps.circuits.success(circuitKey);
        return publish({ ...row, state: "failed", error: "Tool discovery returned an unreadable page." });
      }
      if (deps.circuits) deps.circuits.success(circuitKey);
      return publish({ ...row, state: "failed", error: "Tool discovery returned an unreadable page." });
    }
    for(const raw of data.tools){
      const hyperbrowser = row.id.startsWith("oauth-hyperbrowser-");
      const inputSchema = hyperbrowser
        ? (await import("./connectors/hyperbrowser-mcp.ts")).hyperbrowserAgentInputSchema(String(raw?.name ?? ""), raw?.inputSchema)
        : raw?.inputSchema;
      const item=operationFromTool({ ...raw, inputSchema }, raw);if(!item)continue;if(names.has(item.name)){if(deps.circuits)deps.circuits.success(circuitKey);return publish({ ...row, state: "failed", error: "Tool discovery returned duplicate tool names. Review the server before calling it." });}names.add(item.name);operations.push(item);if(operations.length>MCP_DISCOVERY_MAX_TOOLS){if(deps.circuits)deps.circuits.success(circuitKey);return publish({ ...row, state: "failed", error: "Tool discovery exceeded the safe catalogue size. Existing definitions were not replaced." });}}
    cursor = typeof data.nextCursor === "string" ? data.nextCursor : undefined;
    if (cursor && (cursors.has(cursor) || cursors.size >= MCP_DISCOVERY_MAX_PAGES-1)) { if (deps.circuits) deps.circuits.success(circuitKey); return publish({ ...row, state: "failed", error: "Tool discovery was incomplete or repeated a cursor. Existing definitions were not replaced." }); }
    if (cursor) cursors.add(cursor);
  } while (cursor);
  const state = operations.some(item => item.compatible) ? "ready" : "incompatible";
  // The server answered the handshake and tool listing; a schema mismatch is
  // not an upstream outage, so reaching this point closes the circuit.
  if (deps.circuits) deps.circuits.success(circuitKey);
  return publish({ ...row, operations, state, error: state === "incompatible" ? "No tool has a supported argument schema. Nothing was called." : "" });
}

export async function callCustomConnection(input: {
  userId: string;
  db: ConnectionDb | null;
  id: string;
  operation: string;
  args?: Record<string, unknown>;
  confirmed?: boolean;
  expectedRevision?: string;
  reviewedRevision?: string;
  isHalted?: (userId: string) => boolean | Promise<boolean>;
  fetch?: FetchLike;
  lookup?: DnsLookupFn;
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
  onDispatch?: () => void;
  circuits?: CircuitRegistry;
  circuitKey?: string;
}): Promise<{ ok: boolean; status: CallStatus; text: string; connection: PublicConnection | null; transport: McpCallTransport | null; rpc: McpCallRpc }> {
  const started = Date.now();
  const deadline=AbortSignal.timeout(MCP_DISCOVERY_DEADLINE_MS);
  input={...input,signal:input.signal?AbortSignal.any([input.signal,deadline]):deadline};
  const loaded = await loadRegistry(input.userId, input.db);
  const row = loaded.servers.find((item) => item.id === input.id);
  const connection = row ? toPublic(row) : null;
  if (!row || !connection) return { ok: false, status: "error", text: "That connection is not saved. Nothing was called.", connection: null, transport: null, rpc: null };
  if (!row.enabled) return { ok: false, status: "error", text: "This connection is disabled.", connection, transport: null, rpc: null };
  const revision = connectionRevision(row);
  const stale = () => ({ ok: false, status: "incompatible" as const, text: "The connection or tool definition changed. Review the current connection and approve again. Nothing was called.", connection, transport: null, rpc: null });
  // A local guard or a 2xx shape defect is not an outage: release any half-open trial lease.
  const staleSettled = () => { if (circuits) circuits.success(circuitKey); return stale(); };
  if (input.expectedRevision && input.expectedRevision !== revision) return stale();
  async function stillReviewed() {
    try {
      if (input.signal?.aborted || (input.isHalted && await input.isHalted(input.userId))) return false;
      const latest = (await loadRegistry(input.userId, input.db)).servers.find((item) => item.id === input.id);
      return Boolean(!input.signal?.aborted && latest?.enabled && connectionRevision(latest) === revision);
    } catch { return false; }
  }

  const dispatchDeps = {...input, authorizeDispatch: stillReviewed, isStopped: () => (input.isHalted ?? haltIsOn)(input.userId)};
  const withheld = (status: number) => ({ ok:false, status:"error" as const, text:"The request may have completed, but access changed before its result could be returned. No automatic retry was made.", connection:null, transport:{ok:true,status,ms:Date.now()-started}, rpc:null });
  // The destination answered before the guard tripped: release a half-open trial lease.
  const withheldSettled = (status: number) => { if (circuits) circuits.success(circuitKey); return withheld(status); };
  if (input.operation.toLowerCase() === "model.generate") {
    return { ok: false, status: "incompatible", text: "model.generate is not a connectivity check. Nothing was called.", connection, transport: null, rpc: null };
  }
  const operation = connection.operations.find((item) => item.name === input.operation);
  // Pre-admission guard: the circuit has not been admitted yet, so never settle here.
  if (input.reviewedRevision && input.reviewedRevision !== operation?.revision) return stale();
  if (!operation?.compatible || !operation.inputSchema) {
    return { ok: false, status: "incompatible", text: "This operation has no compatible argument schema. Nothing was called.", connection, transport: null, rpc: null };
  }
  if (connection.auth === "bearer" && !row.token && !row.id.startsWith("oauth-hyperbrowser-")) {
    return { ok: false, status: "missing_config", text: "Bearer auth is selected and no usable token is stored. Nothing was called.", connection, transport: null, rpc: null };
  }
  const mutating = connection.kind === "mcp" || connection.method === "POST";
  if (mutating && input.confirmed !== true) {
    return { ok: false, status: "error", text: "Confirm this call before it runs. Nothing was called.", connection, transport: null, rpc: null };
  }
  const checked = validateArgs(operation.inputSchema, input.args ?? {});
  if (!checked.ok) return { ok: false, status: "incompatible", text: checked.error, connection, transport: null, rpc: null };
  let dispatchArgs: Record<string, unknown> = checked.args;
  if (row.id.startsWith("oauth-hyperbrowser-")) {
    const { safeHyperbrowserApprovedTaskArguments } = await import("./connectors/hyperbrowser-mcp.ts");
    const bounded = safeHyperbrowserApprovedTaskArguments(
      input.operation,
      checked.args,
      Object.keys(operation.inputSchema.properties),
    );
    if (!bounded.ok) return { ok: false, status: "incompatible", text: bounded.error, connection, transport: null, rpc: null };
    dispatchArgs = bounded.args;
  }
  const credential = row.id.startsWith("oauth-hyperbrowser-")
    ? await (await import("./connectors/hyperbrowser-mcp.ts")).hyperbrowserMcpCredential(input.userId, row)
    : row.id.startsWith("oauth-vercel-")
      ? await (await import("./connectors/vercel-mcp.ts")).vercelMcpCredential(input.userId, row)
      : { ok: true as const, token: row.token ?? "" };
  if (!credential.ok) return { ok: false, status: "unauthorized", text: credential.error, connection, transport: null, rpc: null };
  const token = credential.token;
  const headers: Record<string, string> = { accept: "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) };
  async function recordAccess(state: "ready" | "unauthorized", error: string) {
    if (!row || row.state === state || !await stillReviewed()) return;
    if (input.db) {
      await input.db.query(
        "UPDATE mind_mcp_registry SET record = record || $3::jsonb WHERE user_id=$1 AND id=$2 AND record->>'url'=$4 AND record->>'tokenEnc' IS NOT DISTINCT FROM $5 AND record->>'state' IS NOT DISTINCT FROM $6 AND record->>'enabled'='true' AND record->>'deleted' IS DISTINCT FROM 'true'",
        [input.userId, row.id, JSON.stringify({ state, error }), row.url, row.tokenEnc ?? null, row.state ?? null],
      );
    } else {
      await writeRow(input.db, input.userId, { ...row, state, error });
    }
    if (connection) { connection.state = state; connection.error = error; }
  }
  // Production calls share the owner-scoped circuit with discovery; an injected
  // transport is exempt. Auth refusals and schema problems are not outages.
  const circuits = input.circuits ?? (input.fetch ? undefined : sharedIntegrationCircuits);
  const circuitKey = input.circuitKey ?? "owner:" + input.userId + ":mcp:" + row.id;
  if (circuits) {
    const admitted = circuits.admit(circuitKey);
    if (!admitted.allowed) {
      return {
        ok: false,
        status: "error",
        text: "This server is paused after repeated upstream failures. Nothing was called. Try again explicitly after " + (admitted.retryAt ?? "the cooldown") + ".",
        connection,
        transport: null,
        rpc: null,
      };
    }
  }
  async function reportTransportFailure(response: Extract<Awaited<ReturnType<typeof send>>, { ok: false }>) {
    if (circuits) {
      const httpStatus = response.httpStatus > 0 ? response.httpStatus : null;
      // An HTTP answer below 500 (a redirect, 401/403, 400/404/422) or a local
      // policy/authorization refusal means the destination is not down; release
      // any half-open trial lease. Transport failures, timeouts and 408/429/5xx
      // remain outages. Settle before the local access write so a bookkeeping
      // throw cannot leave the lease held.
      const answered = httpStatus !== null && httpStatus < 500 && httpStatus !== 408 && httpStatus !== 429;
      if (answered || response.status === "incompatible" || response.callerAborted === true) {
        // A caller-initiated abort never received an upstream answer and says
        // nothing about the destination: release the half-open trial lease.
        circuits.success(circuitKey);
      } else {
        circuits.failure(circuitKey, { status: httpStatus, retryAfterHeader: httpStatus === 429 ? response.retryAfterHeader ?? null : null });
      }
    }
    if (response.status === "unauthorized") await recordAccess("unauthorized", response.error);
    return { ok: false, status: response.status, text: response.error, connection, transport: { ok: false, status: response.httpStatus, ms: Date.now() - started }, rpc: null };
  }
  if (connection.kind === "http" && connection.method === "GET") {
    if (!await stillReviewed()) return staleSettled();
    let url: URL;
    try {
      url = new URL(row.url ?? "");
    } catch {
      // A saved URL that cannot be parsed is a local guard, not an outage: the
      // request was never dispatched, so release the half-open lease.
      if (circuits) circuits.success(circuitKey);
      return { ok: false, status: "incompatible", text: "That connection URL is not valid. Nothing was called.", connection, transport: null, rpc: null };
    }
    for (const [key, value] of Object.entries(checked.args)) url.searchParams.set(key, String(value));
    const sent = await send(url.toString(), { method: "GET", headers }, dispatchDeps, token);
    if (!sent.ok) return reportTransportFailure(sent);
    // The destination answered; settle before any local bookkeeping can throw.
    if (circuits) circuits.success(circuitKey);
    if (!await stillReviewed()) return withheldSettled(sent.status);
    await recordAccess("ready", "");
    if (!await stillReviewed()) return withheldSettled(sent.status);
    return { ok: true, status: "ok", text: sent.text.slice(0, 8000), connection, transport: { ok: true, status: sent.status, ms: Date.now() - started }, rpc: null };
  }
  if (connection.kind === "http") {
    if (!await stillReviewed()) return staleSettled();
    const sent = await send(row.url ?? "", { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(checked.args) }, dispatchDeps, token);
    if (!sent.ok) return reportTransportFailure(sent);
    // The destination answered; settle before any local bookkeeping can throw.
    if (circuits) circuits.success(circuitKey);
    if (!await stillReviewed()) return withheldSettled(sent.status);
    await recordAccess("ready", "");
    if (!await stillReviewed()) return withheldSettled(sent.status);
    return { ok: true, status: "ok", text: sent.text.slice(0, 8000), connection, transport: { ok: true, status: sent.status, ms: Date.now() - started }, rpc: null };
  }
  const opened = await send(row.url ?? "", {
    method: "POST",
    headers: { ...headers, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "adrians-mind", version: "1" } } }),
  }, dispatchDeps, token);
  if (!opened.ok) return reportTransportFailure(opened);
  if (!initialized(opened.text)) {
    // The server answered HTTP but not a usable MCP initialize result: it is
    // reachable, so a half-open trial resolves rather than staying leased.
    if (circuits) circuits.success(circuitKey);
    return { ok: false, status: "error", text: safeReason("error"), connection, transport: { ok: true, status: opened.status, ms: Date.now() - started }, rpc: { isError: true, content: [{ type: "text", text: safeReason("error") }], structuredContent: null } };
  }
  const reply = rpcEnvelope(opened.text).result;
  const version = reply && typeof reply === "object" && typeof (reply as { protocolVersion?: unknown }).protocolVersion === "string"
    ? (reply as { protocolVersion: string }).protocolVersion : "2024-11-05";
  const protocolHeaders: Record<string, string> = opened.sessionId ? { "mcp-session-id": opened.sessionId, "mcp-protocol-version": version } : {};
  if (opened.sessionId) {
    const ready = await send(row.url ?? "", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json", ...protocolHeaders },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    }, dispatchDeps, token);
    if (!ready.ok) return reportTransportFailure(ready);
  }
  // Recheck the advertised definition in this exact session before a consequential call.
  const cursors = new Set<string>();
  let cursor: string | undefined;
  const refreshed: PublicOperation[] = [];
  let currentOperation: PublicOperation | null = null;
  do {
    const listed = await send(row.url ?? "", {
      method: "POST", headers: { ...headers, "content-type": "application/json", accept: "application/json, text/event-stream", ...protocolHeaders },
      body: JSON.stringify({ jsonrpc: "2.0", id: 10 + cursors.size, method: "tools/list", params: cursor ? { cursor } : {} }),
    }, dispatchDeps, token);
    if (!listed.ok) return reportTransportFailure(listed);
    const catalogue = rpcEnvelope(listed.text).result as { tools?: Parameters<typeof operationFromTool>[0][]; nextCursor?: unknown } | undefined;
    if (!Array.isArray(catalogue?.tools)) return staleSettled();
    for (const tool of catalogue.tools) {
      const candidate = operationFromTool(tool);
      if (candidate) refreshed.push(candidate);
      if (refreshed.length > MCP_DISCOVERY_MAX_TOOLS) return staleSettled();
      if (candidate?.name === operation.name) {
        if (currentOperation) return staleSettled(); // ambiguous duplicate names are not executable
        currentOperation = candidate;
      }
    }
    cursor = typeof catalogue.nextCursor === "string" ? catalogue.nextCursor : undefined;
    if (cursor && (cursors.has(cursor) || cursors.size >= MCP_DISCOVERY_MAX_PAGES-1)) return staleSettled();
    if (cursor) cursors.add(cursor);
  } while (cursor);
  try {
    if (await (input.isHalted ?? haltIsOn)(input.userId)) { if (circuits) circuits.success(circuitKey); return { ...stale(), status: "error", text: "Emergency stop is on. No MCP tool was called." }; }
  } catch { if (circuits) circuits.success(circuitKey); return { ...stale(), status: "error", text: "Emergency stop could not be verified. No MCP tool was called." }; }
  // Legacy catalogues have no full-definition fingerprint and need rediscovery first.
  if (!operation.definitionFingerprint || currentOperation?.definitionFingerprint !== operation.definitionFingerprint) {
    const next = { ...row, operations: refreshed, state: refreshed.some(item => item.compatible) ? "ready" : "incompatible", error: "" };
    // The server answered tools/list; settle before the local catalogue write so a
    // storage throw cannot leave the half-open trial lease held.
    if (circuits) circuits.success(circuitKey);
    const published = await publishDiscovery(input.db, input.userId, row, next);
    return { ...stale(), status: "definition_changed", connection: published ? toPublic(next) : null };
  }
  if (!await stillReviewed()) return staleSettled();
  const called = await send(row.url ?? "", {
    method: "POST",
    headers: { ...headers, "content-type": "application/json", accept: "application/json, text/event-stream", ...protocolHeaders },
    body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: operation.name, arguments: dispatchArgs } }),
  }, dispatchDeps, token);
  if (!called.ok) return reportTransportFailure(called);
  if (!await stillReviewed()) return withheldSettled(called.status);
  const parsed = rpcEnvelope(called.text);
  if (parsed.error) {
    // A JSON-RPC error reply is still a live server answer, not an outage.
    if (circuits) circuits.success(circuitKey);
    const reason = safeReason("error");
    return {
      ok: false,
      status: "error",
      text: reason,
      connection,
      transport: { ok: true, status: called.status, ms: Date.now() - started },
      rpc: { isError: true, content: [{ type: "text", text: reason }], structuredContent: null },
    };
  }
  if (circuits) circuits.success(circuitKey);
  await recordAccess("ready", "");
  if (!await stillReviewed()) return withheldSettled(called.status);
  const rpc = rpcFromResult(parsed.result, token);
  const text = rpc?.content.filter((part) => part.type === "text").map((part) => part.text ?? "").join("\n") ?? "";
  const hasPayload = Boolean(text) || Boolean(rpc && (rpc.content.length > 0 || rpc.structuredContent != null));
  const isError = Boolean(rpc?.isError);
  return {
    ok: !isError && hasPayload,
    status: isError || !hasPayload ? "error" : "ok",
    text: text || (hasPayload ? "" : "The MCP server returned no content. Nothing was invented."),
    connection,
    transport: { ok: true, status: called.status, ms: Date.now() - started },
    rpc,
  };
}
