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
import { circuitDecision, type CircuitRegistry } from "./integration-resilience.ts";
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

/** Resolve chat selection: keep live picks; auto-rewrite dead OpenRouter :free ids to a live free route. */
function resolveSelectionModel(row: StoredProvider, requested: string): { model: string; recovered: boolean } {
  const models = publicRow(row).models;
  if (requested && models.includes(requested)) return { model: requested, recovered: false };
  if (requested && isOpenRouterFreeModel(requested)) {
    const recovered = preserveProviderModel(requested, models);
    if (recovered.available && recovered.model) return { model: recovered.model, recovered: true };
  }
  return { model: requested, recovered: false };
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
    // Persist free-model recovery so DB default matches UI and chat does not keep a dead :free id.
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
