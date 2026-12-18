/**
 * Durable server store and policy helpers for Roadmap System 2 (AI Hub,
 * proof/build-order-roadmap.pdf).
 *
 * Persists owner guardrails (zero-spend default, paid provider opt-ins,
 * owner-approved fallback routing rules, confidential fallback blocking),
 * evaluates unified AI Hub provider availability (so missing providers are
 * explicitly marked "unavailable" and unverified capabilities stay "unverified"),
 * and resolves the Build Engine route through the single AI Hub router.
 */

import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { localDataPath } from "../local-data.ts";
import {
  defaultAiHubGuardrails,
  evaluateFallbackRule,
  evaluateHubProvider,
  evaluateZeroSpend,
  parseAiHubGuardrails,
  type AiHubGuardrails,
  type ConnectionTestEvidence,
  type HubProviderStatus,
} from "./ai-hub-policy.ts";
import { createRoadmapAiHubRouter } from "./ai-hub-router.ts";
import { DryRunBrainAdapter } from "./provider-brain.ts";
import { resolveXaiInferenceApiKey } from "./media/xai-key.ts";
import type { PublicAiProvider } from "./ai-provider-config.server.ts";
import { recordPermissionCenterEvent } from "./permission-center.server.ts";

let customDirectory: string | null = null;

export function setAiHubGuardrailsDirectory(dir: string | null) {
  customDirectory = dir;
}

function storeDir(): string {
  return customDirectory ?? localDataPath("mind-ai-hub-guardrails");
}

function ownerFile(ownerId: string): string {
  const hash = createHash("sha256").update(ownerId).digest("hex");
  return join(storeDir(), `${hash}.json`);
}

export function loadAiHubGuardrails(ownerId: string): AiHubGuardrails {
  try {
    return parseAiHubGuardrails(readFileSync(ownerFile(ownerId), "utf8"));
  } catch {
    return defaultAiHubGuardrails();
  }
}

export async function saveAiHubGuardrails(
  ownerId: string,
  input: unknown,
  options: { actor?: "owner" | "eve" | "agent" | "system"; recordPermission?: boolean } = {},
): Promise<{ ok: true; guardrails: AiHubGuardrails } | { ok: false; error: string }> {
  const actor = options.actor ?? "owner";
  if (actor !== "owner") {
    if (options.recordPermission !== false) {
      await recordPermissionCenterEvent(ownerId, {
        requester: actor,
        action: "provider_key",
        target: "ai-hub-guardrails",
        kind: "refused",
        actor,
        status: "denied",
        detail: "Only the owner can change AI Hub zero-spend or fallback routing rules.",
      });
    }
    return { ok: false, error: "Only the owner can change AI Hub zero-spend or fallback routing rules." };
  }
  const normalized = parseAiHubGuardrails(JSON.stringify(input ?? {}));
  let tmp = "";
  try {
    mkdirSync(storeDir(), { recursive: true, mode: 0o700 });
    const file = ownerFile(ownerId);
    let isLink = false;
    try { isLink = lstatSync(file).isSymbolicLink(); } catch { isLink = false; }
    if (isLink) return { ok: false, error: "AI Hub guardrails could not be saved." };
    tmp = `${file}.${randomUUID()}.tmp`;
    writeFileSync(tmp, JSON.stringify(normalized), { encoding: "utf8", mode: 0o600, flag: "wx" });
    renameSync(tmp, file);
  } catch {
    if (tmp) { try { rmSync(tmp, { force: true }); } catch { /* ignore cleanup error */ } }
    return { ok: false, error: "AI Hub guardrails could not be saved." };
  }
  if (options.recordPermission !== false) {
    await recordPermissionCenterEvent(ownerId, {
      requester: "owner",
      action: "provider_key",
      target: "ai-hub-guardrails",
      kind: "approved",
      actor: "owner",
      status: "approved",
      detail: `Saved AI Hub guardrails (zeroSpend=${normalized.zeroSpendByDefault}, rules=${normalized.approvedFallbackRules.length}, confidentialBlock=${normalized.blockConfidentialFallback}).`,
    });
  }
  return { ok: true, guardrails: normalized };
}

function defaultBuiltInCatalog(env: NodeJS.ProcessEnv = process.env): Array<{
  id: string;
  label: string;
  hasKey: boolean;
  paid: boolean;
  selectedModel: string | null;
  testEvidence: ConnectionTestEvidence | null;
}> {
  const xaiKey = Boolean(resolveXaiInferenceApiKey(env));
  const openAiKey = Boolean(env.OPENAI_API_KEY?.trim());
  const anthropicKey = Boolean(env.ANTHROPIC_API_KEY?.trim());
  const geminiKey = Boolean(env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim());
  const openRouterKey = Boolean(env.OPENROUTER_API_KEY?.trim());
  const groqKey = Boolean(env.GROQ_API_KEY?.trim());
  return [
    {
      id: "grok",
      label: "Grok (xAI)",
      hasKey: xaiKey,
      paid: false, // Existing owner-configured Grok path stays connected under Roadmap §2.
      selectedModel: xaiKey ? "grok-4.20-0309-non-reasoning" : null,
      testEvidence: null, // Capabilities stay unverified until a real connection test proves them.
    },
    { id: "openai", label: "OpenAI", hasKey: openAiKey, paid: true, selectedModel: null, testEvidence: null },
    { id: "anthropic", label: "Anthropic", hasKey: anthropicKey, paid: true, selectedModel: null, testEvidence: null },
    { id: "gemini", label: "Google Gemini", hasKey: geminiKey, paid: true, selectedModel: null, testEvidence: null },
    { id: "openrouter", label: "OpenRouter", hasKey: openRouterKey, paid: false, selectedModel: null, testEvidence: null },
    { id: "groq", label: "Groq", hasKey: groqKey, paid: true, selectedModel: null, testEvidence: null },
  ];
}

/**
 * Evaluate the unified AI Hub provider status list.
 * Missing keys ALWAYS report available: false, status: "unavailable".
 * Vision, audio, and tools stay "unverified" unless a real connection test proved them.
 */
export function buildHubProviderStatuses(
  ownerId: string,
  savedProviders: PublicAiProvider[] = [],
  env: NodeJS.ProcessEnv = process.env,
): HubProviderStatus[] {
  const guardrails = loadAiHubGuardrails(ownerId);
  const builtIns = defaultBuiltInCatalog(env).map((entry) => evaluateHubProvider(entry, guardrails));
  const saved = savedProviders.map((row) => {
    const isFreeOpenRouter = row.host === "openrouter.ai" && row.defaultModel.endsWith(":free");
    const isGrok = row.host === "api.x.ai";
    return evaluateHubProvider(
      {
        id: `custom:${row.id}`,
        label: row.label,
        hasKey: row.hasKey,
        paid: !isFreeOpenRouter && !isGrok,
        selectedModel: row.defaultModel || null,
        // Catalogue listings alone never prove vision, audio, or tool capability.
        testEvidence: null,
      },
      guardrails,
    );
  });
  return [...builtIns, ...saved];
}

export type BuildHubRoute = {
  providerId: string;
  label: string;
  model: string;
  baseUrl: string;
  apiKey: string;
  available: boolean;
  status: HubProviderStatus["status"] | "blocked";
  reason: string;
  routerChecked: true;
};

/**
 * Single AI Hub route resolver for the Build Engine so Build calls one router
 * instead of a blind hardcoded credential check. Preserves Grok on its existing
 * path when configured and refuses unavailable/zero-spend targets honestly.
 */
export async function resolveAiHubBuildTarget(
  ownerId = "dev-user",
  env: NodeJS.ProcessEnv = process.env,
): Promise<BuildHubRoute> {
  const guardrails = loadAiHubGuardrails(ownerId);
  const apiKey = resolveXaiInferenceApiKey(env) || "";
  const status = evaluateHubProvider(
    {
      id: "grok",
      label: "Grok (xAI)",
      hasKey: Boolean(apiKey),
      paid: false,
      selectedModel: apiKey ? "grok-4.20-0309-non-reasoning" : null,
      testEvidence: null,
    },
    guardrails,
  );
  // Route check through the unified ProviderBrainRuntime configured with Roadmap §2 guardrails.
  const router = createRoadmapAiHubRouter({
    ownerId,
    adapters: [
      { id: "grok", adapter: new DryRunBrainAdapter({ dispatch: { ok: true, cost: 0, currency: "USD", rawResponse: { text: "route-check" } } }) },
    ],
    fallbacks: { read: ["grok"] },
    currency: "USD",
    dailyCeiling: 100,
    guardrails,
  });
  await router.wakeAll();
  const routeCheck = await router.router.dispatch({
    id: `build-route-check-${Date.now()}`,
    ownerId,
    taskType: "read",
    prompt: "Check Build Engine route against unified AI Hub policy.",
    providerId: "grok",
    riskTier: "low",
    sessionId: "build-router",
    policyVersion: 1,
  });
  const routerAllowed = routeCheck.status === "completed";
  return {
    providerId: "grok",
    label: status.label,
    model: "grok-4.20-0309-non-reasoning",
    baseUrl: "https://api.x.ai/v1",
    apiKey,
    available: status.available && routerAllowed,
    status: !routerAllowed ? "blocked" : status.status,
    reason: !routerAllowed ? (routeCheck.reason ?? "Blocked by AI Hub routing policy.") : status.reason,
    routerChecked: true,
  };
}

export function checkAiHubZeroSpendForProvider(
  ownerId: string,
  provider: { id: string; paid: boolean },
): { allowed: boolean; reason: string } {
  return evaluateZeroSpend(loadAiHubGuardrails(ownerId), provider);
}

export function checkAiHubFallbackPolicy(
  ownerId: string,
  input: { taskType: string; fromProvider?: string; toProvider: string; confidential?: boolean },
): { allowed: boolean; reason: string } {
  return evaluateFallbackRule(loadAiHubGuardrails(ownerId), input);
}
