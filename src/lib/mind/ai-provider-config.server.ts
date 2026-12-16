/**
 * Server-only, durable bring-your-own-API registry for OpenAI-compatible models.
 * Credentials never go to the browser, logs, or model completion events.
 * Network requests are DNS-validated and pinned, with no redirect following.
 */
import { randomUUID } from "node:crypto";
import { implementedProviderCapabilities, preserveProviderModel, providerRestriction, providerRetryAt, type ProviderCapabilities } from "./provider-lifecycle.ts";
import { providerWireProtocol, modelDiscoveryHeaders, buildProviderChatRequest, parseProviderText, type AiWireProtocol, type ParsedAnswer, type ProviderChatOptions, type TextTurn } from "./ai-provider-native.ts";
import { consumeProviderStream } from "./ai-provider-stream.ts";
import { mergeProviderReceipt } from "./provider-call-stream.ts";
import { readProviderReceipt, type ProviderReceipt } from "./provider-usage.ts";
import { providerDependencies, type ProviderDependency } from "./provider-dependencies.ts";
import { catalogCapabilities, imageCapabilityBlockReason, readModelCapabilityRegistry, type ModelCapabilityRegistry, type ModelCapabilities } from "./model-capabilities.ts";
import type { Sql } from "../db.ts";
import { connectorTokenSecretStatus, encryptSecret, decryptSecret } from "./connectors/crypto.ts";
import { isLocalHostname, isPrivateAddressLiteral, pinnedHttpFetch, resolveAndPinMcpHostname } from "./mcp/http-dns-pin.ts";
import { customProviderBlockReason, isOpenRouterFreeModel, OPENROUTER_FREE_MODEL_REQUIRED, rankCatalogModels, normalizeCatalogModels, modelCompatibility, textModelBlockReason, type CatalogModelProfile, type ModelExecution, validCatalogModelId } from "./provider-catalog.ts";
import { circuitDecision, circuitFailureStatus, sharedIntegrationCircuits, type CircuitRegistry } from "./integration-resilience.ts";
import { readAgentMessage, toProviderMessages, type AgentMessage, type AgentToolCall } from "./agent.ts";
import { OPENROUTER_FREE_ROUTING } from "./provider-catalog.ts";

export type PublicAiProvider = {
  id: string;
  label: string;
  host: string;
  defaultModel: string;
  models: string[];
  modelProfiles?: CatalogModelProfile[];
  status: string;
  lastError: string;
  hasKey: boolean;
  selectedModelAvailable?: boolean;
  catalogCheckedAt?: string | null;
  inferenceVerifiedAt?: string | null;
  inferenceModel?: string;
  inferenceFailedAt?: string | null;
  retryAt?: string | null;
  rateLimitedModel?: string;
  capabilities?: ProviderCapabilities;
  modelCapabilities?: ModelCapabilityRegistry;
};

type StoredProvider = {
  id: string;
  label: string;
  base_url: string;
  key_ciphertext: string;
  default_model: string;
  models: unknown;
  model_profiles?: unknown;
  status: string;
  last_error: string;
  catalog_checked_at?: string | Date | null;
  inference_verified_at?: string | Date | null;
  inference_model?: string;
  inference_failed_at?: string | Date | null;
  retry_after?: string | Date | null;
  rate_limit_model?: string;
  model_capabilities?: unknown;
};

export type AiProviderDependencies = {
  freeOnly?: boolean;
  onDispatch?: () => void;
  sql?: Sql;
  request?: typeof requestProvider;
  decrypt?: (ciphertext: string) => string | null;
  options?: ProviderChatOptions;
  onDelta?: (text: string) => void;
  /** Optional per-owner circuit registry; a breaker pauses repeated failed dispatches. */
  circuits?: CircuitRegistry;
  /** Namespace for the circuit key (e.g. "owner:<id>:custom:<providerId>"). Defaults to "custom:<providerId>". */
  circuitKey?: string;
  /** Injectable clock for circuit decisions. */
  now?: () => number;
};
async function providerSql(deps: AiProviderDependencies): Promise<Sql> {
  return deps.sql || (await import("../db.ts")).getSql();
}
const PROVIDER_COLUMNS = "id, label, base_url, key_ciphertext, default_model, models, status, last_error, catalog_checked_at, inference_verified_at, inference_model, inference_failed_at, retry_after, rate_limit_model, model_capabilities, model_profiles";
function timestamp(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function validModelId(value: string): boolean {
  return validCatalogModelId(value);
}

function baseUrl(raw: string): { ok: true; value: string; host: string } | { ok: false; error: string } {
  try {
    const url = new URL(canonicalProviderBase(raw.trim()));
    const hostname = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search ||
        !hostname || isLocalHostname(hostname) || isPrivateAddressLiteral(hostname) ||
        hostname === "metadata.google.internal" || hostname.endsWith(".internal") ||
        hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
      return { ok: false, error: "Use an HTTPS API base URL on a public host, without embedded credentials or query parameters." };
    }
    const clean = url.toString().replace(/\/+$/, "");
    if (clean.length > 350) return { ok: false, error: "API URL is too long." };
    return { ok: true, value: clean, host: url.host };
  } catch {
    return { ok: false, error: "Enter a valid HTTPS API base URL." };
  }
}

function asModels(value: unknown): string[] {
  let models = value;
  if (typeof models === "string") {
    try { models = JSON.parse(models); } catch { models = []; }
  }
  return Array.isArray(models)
    ? [...new Set(models.filter((v): v is string => typeof v === "string" && validModelId(v)))]
    : [];
}

function asProfiles(value: unknown): CatalogModelProfile[] {
  let raw = value;
  if (typeof raw === "string") { try { raw = JSON.parse(raw); } catch { return []; } }
  return normalizeCatalogModels(Array.isArray(raw) ? raw : raw && typeof raw === "object" ? Object.values(raw) : []);
}
function profileRecord(profiles: CatalogModelProfile[]): Record<string, CatalogModelProfile> {
  return Object.fromEntries(profiles.map((profile) => [profile.id, profile]));
}
/** Atomic per-model receipt update: concurrent different-model calls do not overwrite one another. */
export async function recordModelExecution(sql: Sql, ownerId: string, providerId: string, model: string, receipt: ModelExecution): Promise<void> {
  if (!ownerId?.trim() || !providerId?.trim() || !model?.trim()) {
    throw new Error("Model execution receipt requires non-empty owner, provider, and model ids.");
  }
  await sql.query("update mind_ai_providers set model_profiles = jsonb_set(model_profiles, ARRAY[$3::text], coalesce(model_profiles -> $3, '{}'::jsonb) || jsonb_build_object('id', $3::text, 'lastExecution', $4::jsonb), true) where user_id=$1 and id=$2", [ownerId, providerId, model, JSON.stringify(receipt)]);
}

/** A catalog response may race inference. Retain each latest stored execution receipt atomically. */
export async function recordModelCatalogue(sql: Sql, ownerId: string, providerId: string, input: {
  baseUrl: string; defaultModel: string; models: string[]; status: string; lastError: string; profiles: CatalogModelProfile[];
}): Promise<void> {
  await sql.query(
    `update mind_ai_providers set base_url=$3, default_model=$4, models=$5::jsonb, status=$6, last_error=$7,
     model_profiles=coalesce((select jsonb_object_agg(incoming.key, incoming.value ||
       case when model_profiles -> incoming.key ? 'lastExecution'
       then jsonb_build_object('lastExecution', model_profiles -> incoming.key -> 'lastExecution') else '{}'::jsonb end)
       from jsonb_each($8::jsonb) incoming), '{}'::jsonb), updated_at=now() where user_id=$1 and id=$2`,
    [ownerId, providerId, input.baseUrl, input.defaultModel, JSON.stringify(input.models), input.status, input.lastError, JSON.stringify(profileRecord(input.profiles))],
  );
}

const OFFICIAL_API_BASES: Record<string, string> = {
  "aistudio.google.com": "https://generativelanguage.googleapis.com/v1beta",
  "ai.google.dev": "https://generativelanguage.googleapis.com/v1beta",
  "makersuite.google.com": "https://generativelanguage.googleapis.com/v1beta",
  "platform.openai.com": "https://api.openai.com/v1",
  "console.anthropic.com": "https://api.anthropic.com/v1",
  "console.x.ai": "https://api.x.ai/v1",
  "openrouter.ai": "https://openrouter.ai/api/v1",
};

export function canonicalProviderBase(raw: string): string {
  try {
    const url = new URL(raw.trim());
    const official = OFFICIAL_API_BASES[url.hostname.toLowerCase()];
    return official ?? raw.trim();
  } catch {
    return raw.trim();
  }
}

function publicRow(row: StoredProvider): PublicAiProvider {
  let host = "";
  try { host = new URL(row.base_url).host; } catch { /* never expose a malformed URL */ }
  const models = host === "openrouter.ai" ? asModels(row.models).filter(isOpenRouterFreeModel) : asModels(row.models);
  return {
    id: row.id,
    label: row.label,
    host,
    defaultModel: preserveProviderModel(row.default_model, models).model,
    selectedModelAvailable: preserveProviderModel(row.default_model, models).available,
    models,
    modelProfiles: asProfiles(row.model_profiles).filter((profile) => models.includes(profile.id)),
    status: row.status,
    lastError: row.last_error,
    hasKey: Boolean(row.key_ciphertext),
    catalogCheckedAt: timestamp(row.catalog_checked_at), inferenceVerifiedAt: timestamp(row.inference_verified_at),
    inferenceModel: row.inference_model || "", inferenceFailedAt: timestamp(row.inference_failed_at),
    retryAt: timestamp(row.retry_after), rateLimitedModel: row.rate_limit_model || "", capabilities: implementedProviderCapabilities(host),
    modelCapabilities: readModelCapabilityRegistry(row.model_capabilities),
  };
}

async function rows(sql: Sql, userId: string): Promise<StoredProvider[]> {
  return sql.query<StoredProvider>(
    `select ${PROVIDER_COLUMNS} from mind_ai_providers where user_id = $1 order by created_at desc`,
    [userId],
  );
}

export async function listAiProviders(userId: string, deps: AiProviderDependencies = {}): Promise<PublicAiProvider[]> {
  if (!userId?.trim()) return [];
  const sql = await providerSql(deps);
  const stored = await rows(sql, userId);
  const out: PublicAiProvider[] = [];
  for (const row of stored) {
    const provider = publicRow(row);
    // Persist the recovered model when discovery left a stale default behind.
    if (
      provider.selectedModelAvailable &&
      provider.defaultModel &&
      provider.defaultModel !== row.default_model
    ) {
      await sql.query(
        "update mind_ai_providers set default_model = $3, last_error = '', updated_at = now() where user_id = $1 and id = $2",
        [userId, row.id, provider.defaultModel],
      );
    }
    out.push(provider);
  }
  return out;
}

export async function saveAiProvider(
  userId: string,
  input: { label?: unknown; baseUrl?: unknown; apiKey?: unknown; model?: unknown },
  deps: AiProviderDependencies = {},
): Promise<{ ok: true; provider: PublicAiProvider } | { ok: false; error: string }> {
  if (!userId?.trim()) return { ok: false, error: "Sign in is required." };
  const label = typeof input.label === "string" ? input.label.trim().slice(0, 80) : "";
  const url = baseUrl(typeof input.baseUrl === "string" ? input.baseUrl : "");
  const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
  const model = typeof input.model === "string" ? input.model.trim() : "";
  if (!label) return { ok: false, error: "A provider name is required." };
  if (!url.ok) return url;
  if (!apiKey || apiKey.length > 1500 || /\p{Cc}/u.test(apiKey)) {
    return { ok: false, error: "Enter a valid API key of at most 1500 characters." };
  }
  if (model && !validModelId(model)) return { ok: false, error: "The model ID contains unsupported characters." };
  if (model && url.host === "openrouter.ai" && !isOpenRouterFreeModel(model)) return { ok: false, error: OPENROUTER_FREE_MODEL_REQUIRED };
  const secret = connectorTokenSecretStatus();
  if (!secret.ok) return { ok: false, error: "Credential encryption is not configured. Nothing was saved." };
  const record = {
    id: randomUUID(),
    label,
    base_url: url.value,
    key_ciphertext: encryptSecret(apiKey).ciphertext,
    default_model: model,
    models: model ? [model] : [],
    status: model ? "configured" : "awaiting_discovery",
    last_error: "",
  };
  const sql = await providerSql(deps);
  await sql.query(
    "insert into mind_ai_providers (user_id,id,label,base_url,key_ciphertext,default_model,models,status,last_error) values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)",
    [userId, record.id, record.label, record.base_url, record.key_ciphertext, record.default_model, JSON.stringify(record.models), record.status, record.last_error],
  );
  return { ok: true, provider: publicRow(record) };
}

export async function deleteAiProvider(userId: string, id: string, deps: AiProviderDependencies = {}): Promise<{ ok: boolean }> {
  if (!userId?.trim() || !/^[a-f0-9-]{36}$/i.test(id)) return { ok: false };
  const sql = await providerSql(deps);
  const current = await sql.query<{ id: string }>("select id from mind_ai_providers where user_id = $1 and id = $2", [userId, id]);
  if (!current.length) return { ok: false };
  await sql.query("delete from mind_ai_providers where user_id = $1 and id = $2", [userId, id]);
  return { ok: true };
}

export async function listAiProviderDependencies(userId: string, id: string, deps: AiProviderDependencies = {}): Promise<{ ok: true; dependencies: ProviderDependency[] } | { ok: false; error: string }> {
  if (!userId?.trim()) return { ok: false, error: "Sign in is required." };
  const sql = await providerSql(deps);
  if (!(await rows(sql, userId)).some(row => row.id === id)) return { ok: false, error: "Provider not found for this account." };
  const [row] = await sql.query<{ payload: unknown }>("select payload from mind_snapshot where user_id = $1", [userId]);
  return { ok: true, dependencies: providerDependencies(id, row?.payload) };
}

/** Credential replacement retains the connection identity used by saved chats and model choices. */
export async function rotateAiProviderKey(userId: string, id: string, apiKey: unknown, deps: AiProviderDependencies = {}): Promise<{ ok: true; provider: PublicAiProvider } | { ok: false; error: string }> {
  if (!userId?.trim()) return { ok: false, error: "Sign in is required." };
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!key || key.length > 1500 || /\p{Cc}/u.test(key)) return { ok: false, error: "Enter a valid replacement API key." };
  if (!connectorTokenSecretStatus().ok) return { ok: false, error: "Credential encryption is unavailable. The previous key was preserved." };
  const sql = await providerSql(deps);
  const row = (await rows(sql, userId)).find(item => item.id === id);
  if (!row) return { ok: false, error: "Provider not found for this account." };
  const [updated] = await sql.query<StoredProvider>(`update mind_ai_providers set key_ciphertext=$3,status=$4,last_error='',catalog_checked_at=null,inference_verified_at=null,inference_model='',inference_failed_at=null,retry_after=null,rate_limit_model='',updated_at=now() where user_id=$1 and id=$2 returning ${PROVIDER_COLUMNS}`, [userId, id, encryptSecret(key).ciphertext, row.default_model ? "configured" : "awaiting_discovery"]);
  return updated ? { ok: true, provider: publicRow(updated) } : { ok: false, error: "The connection changed before its credential was replaced." };
}

/** Server-only lookup for the audio adapters already implemented here. Never return this to a client. */
export async function aiProviderSpeechCredential(userId: string, id: string, deps: AiProviderDependencies = {}): Promise<{ ok: true; provider: "xai" | "openai"; key: string } | { ok: false; error: string }> {
  if (!userId?.trim()) return { ok: false, error: "Sign in is required." };
  const sql = await providerSql(deps);
  const row = (await rows(sql, userId)).find(item => item.id === id);
  if (!row) return { ok: false, error: "The selected speech connection is not saved for this account." };
  let url: URL;
  try { url = new URL(row.base_url); }
  catch { return { ok: false, error: "The saved speech connection URL is invalid." }; }
  const host = url.hostname;
  if (url.port || url.pathname.replace(/\/+$/, "") !== "/v1") return { ok: false, error: "Speech requires the official provider v1 endpoint; this custom endpoint has no audio adapter." };
  if (host !== "api.x.ai" && host !== "api.openai.com") return { ok: false, error: "This connected provider has no speech adapter in Mind OS. Keep it as the answer model and select a separate compatible speech engine." };
  const reason = customProviderBlockReason({ ...publicRow(row), model: "speech" });
  if (reason) return { ok: false, error: reason };
  const key = (deps.decrypt || decryptSecret)(row.key_ciphertext);
  if (!key) return { ok: false, error: "The selected speech credential could not be read. Nothing was substituted." };
  return { ok: true, provider: host === "api.x.ai" ? "xai" : "openai", key };
}

export async function setAiProviderModel(userId: string, id: string, model: string, deps: AiProviderDependencies = {}):
  Promise<{ ok: true; provider: PublicAiProvider } | { ok: false; error: string }> {
  if (!userId?.trim()) return { ok: false, error: "Sign in is required." };
  const next = model.trim();
  if (!validModelId(next)) return { ok: false, error: "Invalid model ID." };
  const sql = await providerSql(deps);
  const row = (await rows(sql, userId)).find((item) => item.id === id);
  if (!row) return { ok: false, error: "Provider not found for this account." };
  if (publicRow(row).host === "openrouter.ai" && !isOpenRouterFreeModel(next)) return { ok: false, error: OPENROUTER_FREE_MODEL_REQUIRED };
  const current = asModels(row.models);
  const models = current.includes(next) ? current : [next, ...current];
  const [updated] = await sql.query<StoredProvider>(
    `update mind_ai_providers set default_model = $3, models = $4::jsonb, status = case when status = 'awaiting_discovery' then 'configured' else status end, updated_at = now() where user_id = $1 and id = $2 returning ${PROVIDER_COLUMNS}`,
    [userId, id, next, JSON.stringify(models)],
  );
  return updated ? { ok: true, provider: publicRow(updated) } : { ok: false, error: "Provider not found for this account." };
}

/** A local pre-network guard (invalid saved endpoint, refused hostname) never reached the provider. */
function localProviderGuard(message: string) {
  return Object.assign(new Error(message), { localGuard: true });
}

function isLocalProviderGuard(error: unknown): boolean {
  return error instanceof Error && (error as Error & { localGuard?: boolean }).localGuard === true;
}

export async function readBoundedProviderResponseText(response: {
  headers?: { get(name: string): string | null };
  body?: { getReader: () => ReadableStreamDefaultReader<Uint8Array> } | null;
  text: () => Promise<string>;
}, maxBytes = 8_000_000): Promise<string> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 32_000_000) throw new Error("Invalid provider response byte limit");
  const reader = response.body?.getReader();
  const contentLength = Number(response.headers?.get("content-length") ?? 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    if (reader) void reader.cancel().catch(() => undefined);
    throw new Error("The provider response exceeded the allowed size.");
  }
  if (!reader) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) throw new Error("The provider response exceeded the allowed size.");
    return text;
  }
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        void reader.cancel().catch(() => undefined);
        throw new Error("The provider response exceeded the allowed size.");
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join("");
  } finally { reader.releaseLock(); }
}

async function requestProvider(
  row: StoredProvider,
  path: string,
  init: RequestInit,
  stream?: { kind: AiWireProtocol; onDelta: (text: string) => void },
  onDispatch?: () => void,
): Promise<{ status: number; text: string; requestId: string | null; retryAfter?: string | null; answer?: ParsedAnswer; receipt?: ProviderReceipt; observedModel?: string }> {
  const checked = baseUrl(row.base_url);
  if (!checked.ok) throw localProviderGuard("The saved provider endpoint is not valid.");
  const url = new URL(checked.value + "/" + path);
  const pin = await resolveAndPinMcpHostname(url.hostname);
  if (!pin.ok) throw localProviderGuard("The provider hostname is not publicly reachable.");
  init.signal?.throwIfAborted();
  onDispatch?.();
  const requestSignal = init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(25000)]) : AbortSignal.timeout(25000);
  const response = await pinnedHttpFetch(url, pin.pinnedAddress, pin.hostname, {
    ...init,
    streamResponse: Boolean(stream),
    redirect: "manual",
    signal: requestSignal,
  });
  if (stream && response.ok && response.body && response.headers.get("content-type")?.includes("text/event-stream")) {
    const protocol = url.hostname === "openrouter.ai" ? "openrouter" : stream.kind;
    let receipt = readProviderReceipt(protocol, null, response.headers);
    let observedModel: string | undefined;
    const answer = await consumeProviderStream(stream.kind, response.body, stream.onDelta, event => {
      const value = stream.kind === "anthropic" && event.type === "message_start" && event.message && typeof event.message === "object" ? event.message as Record<string, unknown> : event;
      receipt = mergeProviderReceipt(receipt, readProviderReceipt(protocol, value, response.headers));
      const model = value.model ?? value.modelVersion;
      if (typeof model === "string" && model.trim()) observedModel = model.trim();
    }, requestSignal);
    return { status: response.status, text: "", requestId: receipt.requestId, answer, receipt, observedModel };
  }
  // The status line arrived: a broken or oversize body is a shape defect, not an outage.
  const answeredStatus = response.ok || (response.status !== 408 && response.status !== 429 && response.status < 500);
  const answeredError = (message: string) => Object.assign(new Error(message), { answered: answeredStatus });
  let text = "";
  try {
    text = await readBoundedProviderResponseText(response);
  } catch (caught) {
    // A body read aborted by our request deadline is still a transport outage;
    // only other unreadable/oversize bodies count as provider shape defects.
    if (caught instanceof Error && caught.name === "TimeoutError") throw caught;
    throw answeredError(caught instanceof Error && caught.message.includes("exceeded the allowed size")
      ? "The provider response exceeded the allowed size."
      : "The provider returned an unreadable response.");
  }
  return { status: response.status, text, requestId: response.headers.get("x-request-id"), retryAfter: response.headers.get("retry-after") };
}

function providerError(status: number): string {
  if (status === 401) return "The provider returned 401: this saved API key was not accepted. Check that it belongs to this provider, is still active, and has not been rotated or revoked. No other key or model was substituted.";
  if (status === 403) return "The provider returned 403: the key was recognized but this account, model, or endpoint is not permitted. Check the provider's account access and model permissions. No other model was substituted.";
  if (status === 402) return "The provider requires billing or additional API credit.";
  if (status === 429) return "The provider returned 429 (quota or rate limit). Check your account's allowance.";
  if (status >= 300 && status < 400) return "Provider redirects are not followed.";
  return "The provider returned HTTP " + status + ".";
}

export async function discoverAiModels(userId: string, id: string, deps: AiProviderDependencies = {}):
  Promise<{ ok: true; provider: PublicAiProvider; stage: "catalogue"; usable: boolean } | { ok: false; error: string; provider?: PublicAiProvider; stage: "catalogue" }> {
  if (!userId?.trim()) return { ok: false, stage: "catalogue", error: "Sign in is required." };
  const sql = await providerSql(deps);
  const row = (await rows(sql, userId)).find((item) => item.id === id);
  if (!row) return { ok: false, stage: "catalogue", error: "Provider not found for this account." };
  const key = (deps.decrypt || decryptSecret)(row.key_ciphertext);
  if (!key) return { ok: false, stage: "catalogue", error: "The saved provider credential could not be decrypted.", provider: publicRow(row) };
  const canonical = canonicalProviderBase(row.base_url);
  const requestRow = canonical === row.base_url ? row : { ...row, base_url: canonical };
  // Injected request stubs (tests) stay exempt; production uses the shared breaker.
  const circuits = deps.circuits === undefined ? (deps.request ? null : sharedIntegrationCircuits) : deps.circuits;
  const circuitKey = deps.circuitKey ?? ("owner:" + userId + ":discovery:" + id);
  if (circuits) {
    const decision = circuitDecision(circuits.snapshot(circuitKey), circuitKey, { now: deps.now });
    if (!decision.allowed) {
      return { ok: false, stage: "catalogue", error: "Model discovery is paused after repeated upstream failures. Nothing was sent. Try again explicitly after " + (decision.retryAt ?? "the cooldown") + ".", provider: publicRow(row) };
    }
    circuits.admit(circuitKey);
  }
  let status = row.status;
  let lastError = "";
  let models = asModels(row.models);
  let retryAt: string | null = null;
  let capabilities = readModelCapabilityRegistry(row.model_capabilities);
  let profiles = asProfiles(row.model_profiles);
  let settleStatus: number | null = null;
  let settleRetryAfter: string | null = null;
  let answered = false;
  let localGuard = false;
  try {
    const res = await (deps.request || requestProvider)(requestRow, "models", {
      method: "GET",
      headers: modelDiscoveryHeaders(providerWireProtocol(requestRow.base_url), key),
    });
    settleStatus = res.status;
    settleRetryAfter = res.retryAfter ?? null;
    answered = true;
    if (res.status !== 200) {
      lastError = providerError(res.status);
      if ((res.status === 404 || res.status === 405) && models.length && row.status !== "credentials_rejected" && !["quota_or_rate_limited", "billing_required", "rate_limited"].includes(row.status)) {
        status = "configured";
        lastError = "Model listing is unsupported. The saved model can be tried manually; inference is unverified.";
      } else {
        status = providerRestriction(res.status) ?? (["credentials_rejected", "billing_required", "quota_or_rate_limited", "rate_limited"].includes(row.status) ? row.status : "unavailable");
        if (res.status === 429) retryAt = providerRetryAt(res.retryAfter);
      }
    } else {
      const body = JSON.parse(res.text) as { data?: Array<{ id?: unknown }>; models?: Array<{ id?: unknown; name?: unknown } | string> };
      const found = Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : [];
      const ranked = rankCatalogModels(found);
      const parsed = publicRow(requestRow).host === "openrouter.ai" ? ranked.filter(isOpenRouterFreeModel) : ranked;
      if (parsed.length) {
        models = parsed;
        capabilities = catalogCapabilities(publicRow(requestRow).host, found, parsed);
        profiles = normalizeCatalogModels(found).filter((profile) => parsed.includes(profile.id));
        status = "catalogued";
      } else {
        status = ["credentials_rejected", "billing_required", "quota_or_rate_limited", "rate_limited"].includes(row.status) ? row.status : models.length ? "configured" : "awaiting_discovery";
        lastError = models.length ? "No models were listed. You can try the saved model manually." : "The API did not expose a compatible model catalogue.";
      }
    }
  } catch (caught) {
    if (caught instanceof Error && (caught as Error & { answered?: boolean }).answered === true) answered = true;
    if (isLocalProviderGuard(caught)) localGuard = true;
    if (status !== "credentials_rejected" && !["quota_or_rate_limited", "billing_required", "rate_limited"].includes(status)) status = "unavailable";
    lastError = "Model discovery could not complete. Check the connection and refresh.";
  }
  if (circuits) {
    // Only transport failures (no status) and 408/429/5xx are outages. A
    // non-retryable refusal (401/403/404) or a malformed 2xx body still means
    // the provider answered, so a half-open trial resolves instead of leaking.
    // A local pre-network guard (invalid saved endpoint, refused hostname)
    // never reached the provider either, so it releases the lease too.
    const upstreamOutage = settleStatus !== null ? circuitFailureStatus(settleStatus) : !answered && !localGuard;
    if (upstreamOutage) circuits.failure(circuitKey, { status: settleStatus, retryAfterHeader: settleStatus === 429 ? settleRetryAfter : null });
    else circuits.success(circuitKey);
  }
  const defaultModel = preserveProviderModel(row.default_model, models).model;
  if (defaultModel && !models.includes(defaultModel) && status === "catalogued") lastError = "The selected default model is no longer listed. It was preserved; choose a replacement explicitly before using that selection.";
  await sql.query(
    "update mind_ai_providers set base_url = $3, default_model = $4, models = $5::jsonb, status = $6, last_error = $7, catalog_checked_at = now(), retry_after = $8, rate_limit_model = '', model_capabilities = $10::jsonb, model_profiles = coalesce((select jsonb_object_agg(incoming.key, incoming.value || case when model_profiles -> incoming.key ? 'lastExecution' then jsonb_build_object('lastExecution', model_profiles -> incoming.key -> 'lastExecution') else '{}'::jsonb end) from jsonb_each($11::jsonb) incoming), '{}'::jsonb), updated_at = now() where user_id = $1 and id = $2 and key_ciphertext = $9",
    [userId, id, requestRow.base_url, defaultModel, JSON.stringify(models), status, lastError, retryAt, row.key_ciphertext, JSON.stringify(capabilities), JSON.stringify(profileRecord(profiles))],
  );
  const provider = publicRow({ ...requestRow, default_model: defaultModel, models, status, last_error: lastError, catalog_checked_at: new Date().toISOString(), retry_after: retryAt, rate_limit_model: "", model_capabilities: capabilities, model_profiles: profileRecord(profiles) });
  const usable = !customProviderBlockReason(provider);
  return usable ? { ok: true, provider, stage: "catalogue", usable } : { ok: false, error: lastError || "Provider discovery did not establish readiness.", provider, stage: "catalogue" };
}

export { parseCustomProviderChoice } from "./provider-catalog.ts";

function customPolicyError(row: StoredProvider, model: string, freeOnly?: boolean, messages: TextTurn[] = []): string | null {
  if (freeOnly && !(publicRow(row).host === "openrouter.ai" && isOpenRouterFreeModel(model))) {
    return "Free-only mode requires a route that enforces zero-price execution. Nothing was sent.";
  }
  const profile = asProfiles(row.model_profiles).find((item) => item.id === model);
  const textBlock = textModelBlockReason(publicRow(row).host, model, profile);
  if (textBlock) return textBlock;
  const compatibility = modelCompatibility(profile, {
    input: messages.some((message) => message.images?.length) ? ["text", "image"] : ["text"], output: ["text"],
    estimatedInputTokens: Math.ceil(messages.reduce((total, message) => total + message.content.length, 0) / 3),
  });
  return compatibility.compatible ? null : compatibility.reason;
}

/** Side-effect-free configuration preflight for a plan, before any helper/model request. */
export async function validateCustomProviderSelection(userId: string, selection: { id: string; model: string }, deps: AiProviderDependencies = {}): Promise<{ ok: true; capabilities?: ModelCapabilities; host?: string } | { ok: false; error: string }> {
  if (!userId?.trim()) return { ok: false, error: "Sign in is required." };
  const row = (await rows(await providerSql(deps), userId)).find(item => item.id === selection.id);
  if (!row) return { ok: false, error: "The selected provider is no longer saved for this account. Choose a connection explicitly." };
  const host = publicRow(row).host;
  const blocked = customProviderBlockReason({ ...publicRow(row), model: selection.model });
  if (blocked) return { ok: false, error: blocked };
  if (!asModels(row.models).includes(selection.model)) return { ok: false, error: "The selected model is not in this connection's catalogue. Refresh and choose a model explicitly." };
  if (host === "openrouter.ai" && !isOpenRouterFreeModel(selection.model)) return { ok: false, error: OPENROUTER_FREE_MODEL_REQUIRED };
  const policyError = customPolicyError(row, selection.model, deps.freeOnly);
  if (policyError) return { ok: false, error: policyError };
  const capabilities = readModelCapabilityRegistry(row.model_capabilities)[selection.model];
  const effectiveOutputTokens = deps.options?.controls?.answerTokens ?? (providerWireProtocol(row.base_url) === "anthropic" ? 2048 : undefined);
  if (effectiveOutputTokens !== undefined && capabilities?.maxOutputTokens !== undefined && effectiveOutputTokens > capabilities.maxOutputTokens) return { ok: false, error: `The selected model declares a maximum output of ${capabilities.maxOutputTokens} tokens. Reduce the answer budget explicitly; nothing was sent.` };
  if (deps.options?.images?.length) { const imageReason = imageCapabilityBlockReason(host, selection.model, row.model_capabilities); if (imageReason) return { ok: false, error: imageReason }; }
  if (!(deps.decrypt || decryptSecret)(row.key_ciphertext)) return { ok: false, error: "The selected provider credential could not be read. No helpers were called." };
  return { ok: true, capabilities, host };
}

/**
 * Agent validation for a saved owner BYOK connection. Tool calls are enabled
 * only when the saved model catalogue explicitly confirms supportsTools=true.
 * OpenRouter additionally requires a :free model and verified zero token prices.
 * The exact owner credential and saved model are used; no environment key or fallback is consulted.
 */
export async function validateCustomAgentProviderSelection(
  userId: string,
  selection: { id: string; model: string },
  deps: AiProviderDependencies = {},
): Promise<{ ok: true; providerId: string; openRouterFree: boolean } | { ok: false; error: string }> {
  if (!userId?.trim()) return { ok: false, error: "Sign in is required." };
  const row = (await rows(await providerSql(deps), userId)).find(item => item.id === selection.id);
  if (!row) return { ok: false, error: "The selected API connection is not saved for this account." };
  const provider = publicRow(row);
  const protocol = providerWireProtocol(row.base_url);
  if (protocol !== "openai") {
    return { ok: false, error: "This connected model uses a native API without the OpenAI-compatible tool-call adapter. Choose a model with a supported tool adapter; nothing was sent." };
  }
  const blocked = customProviderBlockReason({ ...provider, model: selection.model });
  if (blocked) return { ok: false, error: blocked };
  if (!provider.models.includes(selection.model) || !asModels(row.models).includes(selection.model)) {
    return { ok: false, error: "The selected model is not in the saved connection's current catalogue." };
  }
  const profile = asProfiles(row.model_profiles).find(item => item.id === selection.model);
  if (!profile || profile.supportsTools !== true) {
    return { ok: false, error: "The selected model's catalogue does not confirm function/tool calling. Choose a model that explicitly advertises tool support; nothing was sent." };
  }
  const openRouterFree = provider.host === "openrouter.ai" && isOpenRouterFreeModel(selection.model);
  if (provider.host === "openrouter.ai" && !openRouterFree) {
    return { ok: false, error: OPENROUTER_FREE_MODEL_REQUIRED };
  }
  if (deps.freeOnly && !openRouterFree) {
    return { ok: false, error: "Free-only mode requires a verified zero-price OpenRouter model. Nothing was sent." };
  }
  const compatibility = modelCompatibility(profile, {
    input: ["text"], output: ["text"], tools: true, freeOnly: deps.freeOnly === true,
  });
  if (!compatibility.compatible) return { ok: false, error: compatibility.reason };
  const outputLimit = readModelCapabilityRegistry(row.model_capabilities)[selection.model]?.maxOutputTokens;
  const requestedOutput = deps.options?.controls?.answerTokens;
  if (requestedOutput !== undefined && outputLimit !== undefined && requestedOutput > outputLimit) {
    return { ok: false, error: "The selected model allows at most " + outputLimit + " output tokens. Lower the answer budget explicitly; nothing was sent." };
  }
  if (!(deps.decrypt || decryptSecret)(row.key_ciphertext)) {
    return { ok: false, error: "The saved API credential could not be read. Nothing was sent." };
  }
  const providerId = openRouterFree ? "openrouter"
    : provider.host === "api.groq.com" ? "groq"
    : provider.host === "api.openai.com" ? "openai"
    : provider.host === "api.x.ai" ? "xai"
    : `custom:${row.id}`;
  return { ok: true, providerId, openRouterFree };
}

export type CustomAgentRoundResult =
  | { ok: true; text: string; toolCalls: AgentToolCall[]; model: string; requestId: string | null; usage: ProviderReceipt["usage"]; dispatched: true }
  | { ok: false; error: string; dispatched: boolean; httpStatus?: number };

/**
 * One metered agent round using the signed-in owner's saved BYOK record. It shares the same HTTPS/DNS-pinned transport and encrypted key store
 * as normal custom chat; callers reserve and settle each round independently.
 */
export async function executeCustomAgentRound(
  userId: string,
  selection: { id: string; model: string },
  messages: AgentMessage[],
  tools: Array<{ type: "function"; function: { name: string; description: string; parameters: object } }>,
  signal: AbortSignal,
  deps: AiProviderDependencies = {},
): Promise<CustomAgentRoundResult> {
  let dispatched = false;
  if (!userId?.trim()) return { ok: false, error: "Sign in is required.", dispatched };
  const sql = await providerSql(deps);
  const row = (await rows(sql, userId)).find(item => item.id === selection.id);
  if (!row) return { ok: false, error: "The selected API connection is no longer saved for this account.", dispatched };
  const validation = await validateCustomAgentProviderSelection(userId, selection, { ...deps, sql });
  if (!validation.ok) return { ...validation, dispatched };
  if (!tools.length || tools.length > 80 || tools.some(tool => !tool?.function?.name || !tool.function.parameters)) {
    return { ok: false, error: "The connected tool catalogue is invalid or exceeds the supported bound. Nothing was sent.", dispatched };
  }
  const key = (deps.decrypt || decryptSecret)(row.key_ciphertext);
  if (!key) return { ok: false, error: "The saved API credential could not be decrypted.", dispatched };
  const profile = asProfiles(row.model_profiles).find(item => item.id === selection.model);
  if (!profile || profile.supportsTools !== true) {
    return { ok: false, error: "The selected model no longer declares tool calling. Nothing was sent.", dispatched };
  }
  const openRouterFree = validation.openRouterFree;
  const protocol = providerWireProtocol(row.base_url);
  if (protocol !== "openai") return { ok: false, error: "This connection's native API does not support the current function-call adapter.", dispatched };
  const payload = {
    model: selection.model,
    messages: toProviderMessages(messages),
    tools,
    tool_choice: "auto",
    max_tokens: deps.options?.controls?.answerTokens ?? 500,
    temperature: 0.2,
    stream: false,
    ...(openRouterFree ? { provider: OPENROUTER_FREE_ROUTING } : {}),
  };
  // The agent round reuses the same saved BYOK record and transport as custom chat,
  // so it shares the custom:<row.id> breaker: a paused connection must not be retried
  // by the agent loop while chat is paused, and a successful round recovers it.
  const circuitKey = deps.circuitKey ?? ("custom:" + row.id);
  if (deps.circuits) {
    const decision = circuitDecision(deps.circuits.snapshot(circuitKey), circuitKey, { now: deps.now });
    if (!decision.allowed) {
      return { ok: false, error: "The provider is paused after repeated upstream failures. Nothing was sent. Try again explicitly after " + decision.retryAt + ".", dispatched };
    }
    deps.circuits.admit(circuitKey);
  }
  // A local dispatch-record failure before any request leaves this process is
  // not an upstream outage: the catch releases the admitted breaker lease.
  let localDispatchRefusal = false;
  const markAgentDispatch = () => {
    try { deps.onDispatch?.(); }
    catch { localDispatchRefusal = true; throw new Error("The dispatch could not be recorded locally."); }
    dispatched = true;
  };
  try {
    const result = await (deps.request || requestProvider)(row, "chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer " + key, "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    }, undefined, markAgentDispatch);
    if (result.status < 200 || result.status >= 300) {
      if (deps.circuits) {
        const outage = result.status === 408 || result.status === 429 || result.status >= 500;
        if (outage) deps.circuits.failure(circuitKey, { status: result.status, retryAfterHeader: result.retryAfter ?? null });
        else deps.circuits.success(circuitKey);
      }
      const error = providerError(result.status);
      await recordModelExecution(sql, userId, row.id, selection.model, {
        outcome: result.status === 429 ? "rate_limited" : result.status === 403 ? "permission_denied" : "failed",
        at: new Date().toISOString(), requestedModel: selection.model, error,
      }).catch(() => undefined);
      return { ok: false, error, dispatched, httpStatus: result.status >= 400 && result.status < 500 ? result.status : undefined };
    }
    let data: unknown;
    try { data = JSON.parse(result.text); } catch { data = null; }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      // A 2xx with an unreadable body is a malformed answer, not an outage.
      if (deps.circuits) deps.circuits.success(circuitKey);
      return { ok: false, error: "The connected API returned an unreadable agent response.", dispatched };
    }
    const parsed = readAgentMessage(data);
    if (!parsed.text.trim() && !parsed.toolCalls.length) {
      await recordModelExecution(sql, userId, row.id, selection.model, {
        outcome: "failed", at: new Date().toISOString(), requestedModel: selection.model,
        error: "No usable assistant message or tool call was returned.",
      }).catch(() => undefined);
      if (deps.circuits) deps.circuits.success(circuitKey);
      return { ok: false, error: "The connected API returned no usable assistant message or tool call.", dispatched };
    }
    if (deps.circuits) deps.circuits.success(circuitKey);
    const providerHost = publicRow(row).host;
    const receiptProvider = openRouterFree ? "openrouter" : providerHost === "api.groq.com" ? "groq" : providerHost === "api.x.ai" ? "xai" : "openai";
    const receipt = readProviderReceipt(receiptProvider, data as Record<string, unknown>);
    const reported = (data as { model?: unknown }).model;
    await recordModelExecution(sql, userId, row.id, selection.model, {
      outcome: "succeeded", at: new Date().toISOString(), requestedModel: selection.model,
      ...(typeof reported === "string" ? { reportedModel: reported } : {}),
    }).catch(() => undefined);
    return {
      ok: true, ...parsed, model: typeof reported === "string" ? reported : selection.model,
      requestId: result.requestId ?? receipt.requestId ?? null, usage: receipt.usage ?? null, dispatched: true,
    };
  } catch (caught) {
    if (localDispatchRefusal) {
      if (deps.circuits) deps.circuits.success(circuitKey);
      return { ok: false, error: "The dispatch could not be recorded locally. Nothing was sent.", dispatched: false };
    }
    if (deps.circuits) {
      // A caller-owned cancel (not our own deadline) is not an upstream outage.
      if (caught instanceof Error && (caught as Error & { answered?: boolean }).answered === true) deps.circuits.success(circuitKey);
      else if (isLocalProviderGuard(caught)) deps.circuits.success(circuitKey);
      else if (signal?.aborted && !(caught instanceof Error && caught.name === "TimeoutError")) deps.circuits.success(circuitKey);
      else deps.circuits.failure(circuitKey, { status: null });
    }
    if (isLocalProviderGuard(caught)) {
      return { ok: false, error: caught instanceof Error ? caught.message : "The saved provider endpoint is not usable. Nothing was sent.", dispatched: false };
    }
    return { ok: false, error: "The saved provider connection could not complete this request. No other provider was substituted.", dispatched };
  }
}

export async function executeCustomChat(
  userId: string,
  selection: { id: string; model: string },
  messages: TextTurn[],
  signal?: AbortSignal,
  deps: AiProviderDependencies = {},
): Promise<
  ({ ok: true; text: string; model: string; provider: string; delivery: "streamed" | "buffered"; requestId: string | null; usage: { prompt_tokens?: number; completion_tokens?: number } | null } |
  { ok: false; error: string; httpStatus?: number; model?: string; provider?: string }) & Partial<ProviderReceipt> & { dispatched: boolean; requestedModel: string; executionLocation: "hosted" }
> {
  let dispatched = false;
  const execution = () => ({ dispatched, requestedModel: selection.model, executionLocation: "hosted" as const });
  if (!userId?.trim()) return { ...execution(), ok: false, error: "Sign in is required." };
  let localDispatchRefusal = false;
  // A local dispatch-record failure before any request leaves this process is
  // not an upstream outage: the catch releases the admitted breaker lease.
  const mark = () => {
    try { deps.onDispatch?.(); }
    catch { localDispatchRefusal = true; throw new Error("The dispatch could not be recorded locally."); }
    dispatched = true;
  };
  const sql = await providerSql(deps);
  const row = (await rows(sql, userId)).find((item) => item.id === selection.id);
  if (!row) return { ...execution(), ok: false, error: "Custom provider is not saved for this account." };
  const blockReason = customProviderBlockReason({ ...publicRow(row), model: selection.model });
  if (blockReason) return { ...execution(), ok: false, error: blockReason };
  if (!asModels(row.models).includes(selection.model)) return { ...execution(), ok: false, error: "Model is not in the saved provider's catalogue." };
  const policyError = customPolicyError(row, selection.model, deps.freeOnly, messages);
  if (policyError) return { ...execution(), ok: false, error: policyError, httpStatus: 400 };
  const maxOutputTokens = readModelCapabilityRegistry(row.model_capabilities)[selection.model]?.maxOutputTokens;
  const effectiveOutputTokens = deps.options?.controls?.answerTokens ?? (providerWireProtocol(row.base_url) === "anthropic" ? 2048 : undefined);
  if (effectiveOutputTokens !== undefined && maxOutputTokens !== undefined && effectiveOutputTokens > maxOutputTokens) return { ...execution(), ok: false, error: `The selected model declares a maximum output of ${maxOutputTokens} tokens. Reduce the answer budget explicitly; nothing was sent.`, httpStatus: 400 };
  const key = row.key_ciphertext && (deps.decrypt || decryptSecret)(row.key_ciphertext);
  if (!key) return { ...execution(), ok: false, error: "The saved provider credential could not be decrypted." };
  if (!messages.length || !messages.some((m) => m.role === "user")) return { ...execution(), ok: false, error: "No user message was supplied." };
  const circuitKey = deps.circuitKey ?? ("custom:" + row.id);
  if (deps.circuits) {
    const decision = circuitDecision(deps.circuits.snapshot(circuitKey), circuitKey, { now: deps.now });
    if (!decision.allowed) {
      return { ...execution(), ok: false, error: "The provider is paused after repeated upstream failures. Nothing was sent. Try again explicitly after " + decision.retryAt + "." };
    }
    deps.circuits.admit(circuitKey);
  }
  try {
    const kind = providerWireProtocol(row.base_url);
    const freeOpenRouter = publicRow(row).host === "openrouter.ai";
    // Post-admission local guards never reached the provider: release any half-open trial lease.
    if (freeOpenRouter && !isOpenRouterFreeModel(selection.model)) { if (deps.circuits) deps.circuits.success(circuitKey); return { ...execution(), ok: false, error: OPENROUTER_FREE_MODEL_REQUIRED }; }
    if (deps.options?.images?.length || messages.some(message => message.images?.length)) { const imageReason = imageCapabilityBlockReason(publicRow(row).host, selection.model, row.model_capabilities); if (imageReason) { if (deps.circuits) deps.circuits.success(circuitKey); return { ...execution(), ok: false, error: imageReason }; } }
    let request: ReturnType<typeof buildProviderChatRequest>;
    try {
      request = buildProviderChatRequest(kind, key, selection.model, messages, freeOpenRouter, { ...deps.options, stream: Boolean(deps.onDelta) });
    } catch (error) {
      // The request could not be built locally (attachment validation, token
      // budget): nothing reached the provider, so release the admitted trial
      // instead of recording an outage.
      if (deps.circuits) deps.circuits.success(circuitKey);
      return { ...execution(), ok: false, error: error instanceof Error ? error.message : "The request could not be built. Nothing was sent." };
    }
    const res = await (deps.request || requestProvider)(row, request.path, {
      method: "POST",
      headers: request.headers,
      body: request.body,
      signal,
    }, deps.onDelta ? { kind, onDelta: deps.onDelta } : undefined, mark);
    let payload: Record<string, unknown> | null = null;
    try { const value: unknown = JSON.parse(res.text); if (value && typeof value === "object" && !Array.isArray(value)) payload = value as Record<string, unknown>; } catch { /* Stream receipts and HTTP headers can still carry observed usage. */ }
    // Injected transports may return an HTTP receipt directly. The response is
    // already in hand, so a local accounting throw here cannot un-send it.
    if (!dispatched) { dispatched = true; try { deps.onDispatch?.(); } catch { /* post-answer bookkeeping is not an outage */ } }
    const receipt = res.receipt ?? readProviderReceipt(freeOpenRouter ? "openrouter" : kind, payload);
    const observedModel = res.observedModel ?? payload?.model ?? payload?.modelVersion;
    const evidence = { ...execution(), ...receipt, requestId: res.requestId ?? receipt.requestId, provider: row.label,
      ...(typeof observedModel === "string" && observedModel.trim() ? { model: observedModel.trim() } : {}) };
    const record = async (outcome: ModelExecution["outcome"], error?: string) => {
      await recordModelExecution(sql, userId, row.id, selection.model, {
        outcome, at: new Date().toISOString(), requestedModel: selection.model,
        reportedModel: typeof observedModel === "string" ? observedModel : undefined, error,
      }).catch(() => undefined);
    };
    if (res.status < 200 || res.status >= 300) {
      if (deps.circuits) {
        const outage = res.status === 408 || res.status === 429 || res.status >= 500;
        if (outage) deps.circuits.failure(circuitKey, { status: res.status, retryAfterHeader: res.retryAfter ?? null });
        else deps.circuits.success(circuitKey);
      }
      const error = providerError(res.status);
      await record(res.status === 429 ? "rate_limited" : res.status === 403 ? "permission_denied" : "failed", error);
      const restriction = providerRestriction(res.status) || (res.status >= 500 ? "unavailable" : row.status);
      try { await sql.query("update mind_ai_providers set status=$3,last_error=$4,inference_failed_at=now(),retry_after=$5,rate_limit_model=$6,updated_at=now() where user_id=$1 and id=$2 and key_ciphertext=$7", [userId, row.id, restriction, error, res.status === 429 ? providerRetryAt(res.retryAfter) : null, res.status === 429 ? selection.model : "", row.key_ciphertext]); } catch { /* A bookkeeping outage cannot erase an actual provider failure receipt. */ }
      return { ...evidence, ok: false, error, httpStatus: res.status >= 400 && res.status < 500 ? res.status : undefined };
    }
    const parsed = res.answer || parseProviderText(kind, res.text);
    if (parsed.ok && !res.answer && deps.onDelta) deps.onDelta(parsed.text);
    if (!parsed.ok) {
      // An incomplete stream caused by the request deadline is a transport
      // outage; other unusable 2xx answers remain answered shape defects.
      if (parsed.timedOut) deps.circuits?.failure(circuitKey, { status: null });
      else deps.circuits?.success(circuitKey);
      await record("failed", "Provider answer unavailable.");
      return { ...evidence, ...parsed };
    }
    if (deps.circuits) deps.circuits.success(circuitKey);
    await record("succeeded");
    // A completed paid answer is retained even if readiness bookkeeping is temporarily unavailable.
    try { await sql.query("update mind_ai_providers set status='catalogued',last_error='',inference_verified_at=now(),inference_model=$3,retry_after=null,rate_limit_model='',updated_at=now() where user_id=$1 and id=$2 and key_ciphertext=$4", [userId, row.id, parsed.model, row.key_ciphertext]); } catch { /* The response itself remains the inference evidence. */ }
    return {
      ...evidence, ok: true, text: parsed.text, model: parsed.model, provider: row.label,
      delivery: res.answer ? "streamed" : "buffered", requestId: res.requestId ?? receipt.requestId, usage: receipt.usage ?? parsed.usage,
    };
  } catch (caught) {
    if (localDispatchRefusal) {
      if (deps.circuits) deps.circuits.success(circuitKey);
      return { ...execution(), ok: false, error: "The dispatch could not be recorded locally. Nothing was sent." };
    }
    if (deps.circuits) {
      if (caught instanceof Error && (caught as Error & { answered?: boolean }).answered === true) deps.circuits.success(circuitKey);
      else if (isLocalProviderGuard(caught)) deps.circuits.success(circuitKey);
      else if (signal?.aborted && !(caught instanceof Error && caught.name === "TimeoutError")) deps.circuits.success(circuitKey);
      else deps.circuits.failure(circuitKey, { status: null });
    }
    if (isLocalProviderGuard(caught)) {
      return { ...execution(), ok: false, error: caught instanceof Error ? caught.message : "The saved provider endpoint is not usable. Nothing was sent." };
    }
    return { ...execution(), ok: false, error: "The provider could not be reached or returned an unreadable response." };
  }
}
