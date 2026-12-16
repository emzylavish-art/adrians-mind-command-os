/**
 * AI Hub policy module for Roadmap System 2 (proof/build-order-roadmap.pdf).
 *
 * Enforces:
 *  - Missing keys report as unavailable (never pretended to be ready)
 *  - Capabilities (vision, audio, tools) stay unverified unless a connection test proves them
 *  - New paid providers stay in zero-spend mode until the owner explicitly opts in
 *  - Grok stays connected on the existing path when configured
 *  - Fallback to another provider happens only under an owner-approved routing rule
 *  - Confidential text never leaves its selected provider without an approved rule allowing confidential routing
 */

import { ProviderBrainRuntime, type ProviderBrainAdapter, type PermissionPolicy } from "./provider-brain.ts";

export type CapabilityProofState = "verified" | "unverified" | "unsupported";

export interface ConnectionTestEvidence {
  testedAt: string;
  source: "connection_test" | "catalogue" | "none";
  vision?: boolean | null;
  audio?: boolean | null;
  tools?: boolean | null;
}

export interface VerifiedModalityMap {
  vision: CapabilityProofState;
  audio: CapabilityProofState;
  tools: CapabilityProofState;
  note: string;
}

export interface ApprovedFallbackRule {
  id: string;
  taskType: string;
  fromProvider?: string;
  toProvider: string;
  approvedByOwner: boolean;
  allowConfidential?: boolean;
}

export interface AiHubGuardrails {
  version: 1;
  zeroSpendByDefault: boolean;
  paidOptInProviders: string[];
  requireApprovedFallbackRules: boolean;
  blockConfidentialFallback: boolean;
  approvedFallbackRules: ApprovedFallbackRule[];
}

export function defaultAiHubGuardrails(): AiHubGuardrails {
  return {
    version: 1,
    zeroSpendByDefault: true,
    paidOptInProviders: [],
    requireApprovedFallbackRules: true,
    blockConfidentialFallback: true,
    approvedFallbackRules: [],
  };
}

export function aiHubGuardrailsKey(ownerId: string): string {
  return `amcos.ai-hub-guardrails.v1.${encodeURIComponent(ownerId)}`;
}

export function parseAiHubGuardrails(raw: string | null): AiHubGuardrails {
  if (!raw) return defaultAiHubGuardrails();
  try {
    const data = JSON.parse(raw) as Partial<AiHubGuardrails>;
    if (!data || data.version !== 1) return defaultAiHubGuardrails();
    return {
      version: 1,
      zeroSpendByDefault: data.zeroSpendByDefault !== false,
      paidOptInProviders: Array.isArray(data.paidOptInProviders)
        ? [...new Set(data.paidOptInProviders.filter((id): id is string => typeof id === "string" && id.trim().length > 0))]
        : [],
      requireApprovedFallbackRules: data.requireApprovedFallbackRules !== false,
      blockConfidentialFallback: data.blockConfidentialFallback !== false,
      approvedFallbackRules: Array.isArray(data.approvedFallbackRules)
        ? data.approvedFallbackRules.filter((rule): rule is ApprovedFallbackRule =>
            Boolean(rule && typeof rule.id === "string" && typeof rule.taskType === "string" && typeof rule.toProvider === "string" && typeof rule.approvedByOwner === "boolean"),
          )
        : [],
    };
  } catch {
    return defaultAiHubGuardrails();
  }
}

export interface HubProviderInput {
  id: string;
  label: string;
  hasKey: boolean;
  paid: boolean;
  selectedModel?: string | null;
  testEvidence?: ConnectionTestEvidence | null;
}

export interface HubProviderStatus {
  id: string;
  label: string;
  available: boolean;
  status: "connected" | "unavailable" | "zero_spend";
  reason: string;
  selectedModel: string | null;
  capabilities: VerifiedModalityMap;
}

/**
 * Only a real connection test receipt can mark vision, audio, or tools as verified.
 * Catalogue listings alone always remain "unverified".
 */
export function verifiedModalities(evidence: ConnectionTestEvidence | null | undefined): VerifiedModalityMap {
  if (!evidence || evidence.source !== "connection_test" || !evidence.testedAt) {
    return {
      vision: "unverified",
      audio: "unverified",
      tools: "unverified",
      note: "Not marked able to see, hear, or call tools until a connection test proves it.",
    };
  }
  const mapValue = (value: boolean | null | undefined): CapabilityProofState =>
    value === true ? "verified" : value === false ? "unsupported" : "unverified";
  return {
    vision: mapValue(evidence.vision),
    audio: mapValue(evidence.audio),
    tools: mapValue(evidence.tools),
    note: `Connection test recorded at ${evidence.testedAt}.`,
  };
}

export function evaluateZeroSpend(
  guardrails: Pick<AiHubGuardrails, "zeroSpendByDefault" | "paidOptInProviders">,
  provider: { id: string; paid: boolean },
): { allowed: boolean; reason: string } {
  if (!provider.paid || !guardrails.zeroSpendByDefault) {
    return { allowed: true, reason: "Zero-spend restriction does not block this provider." };
  }
  if (guardrails.paidOptInProviders.includes(provider.id)) {
    return { allowed: true, reason: "Owner explicitly opted this paid provider out of zero-spend." };
  }
  return {
    allowed: false,
    reason: `Provider ${provider.id} is in zero-spend mode until you explicitly opt in. No credits were purchased.`,
  };
}

export function evaluateHubProvider(
  provider: HubProviderInput,
  guardrails: AiHubGuardrails = defaultAiHubGuardrails(),
): HubProviderStatus {
  const capabilities = verifiedModalities(provider.testEvidence);
  if (!provider.hasKey) {
    return {
      id: provider.id,
      label: provider.label,
      available: false,
      status: "unavailable",
      reason: "API key is missing; provider is unavailable.",
      selectedModel: provider.selectedModel ?? null,
      capabilities,
    };
  }
  const spend = evaluateZeroSpend(guardrails, provider);
  if (!spend.allowed) {
    return {
      id: provider.id,
      label: provider.label,
      available: false,
      status: "zero_spend",
      reason: spend.reason,
      selectedModel: provider.selectedModel ?? null,
      capabilities,
    };
  }
  return {
    id: provider.id,
    label: provider.label,
    available: true,
    status: "connected",
    reason:
      provider.id === "grok" || provider.id === "xai"
        ? "Grok remains connected on the existing path."
        : "Provider credential is present and permitted under current zero-spend settings.",
    selectedModel: provider.selectedModel ?? null,
    capabilities,
  };
}

export function evaluateFallbackRule(
  guardrails: Pick<AiHubGuardrails, "requireApprovedFallbackRules" | "blockConfidentialFallback" | "approvedFallbackRules">,
  input: { taskType: string; fromProvider?: string; toProvider: string; confidential?: boolean },
): { allowed: boolean; reason: string } {
  const matches = guardrails.approvedFallbackRules.filter(
    (rule) =>
      rule.approvedByOwner &&
      rule.taskType === input.taskType &&
      rule.toProvider === input.toProvider &&
      (!rule.fromProvider || rule.fromProvider === input.fromProvider),
  );
  if (input.confidential && guardrails.blockConfidentialFallback) {
    const allowedConfidential = matches.some((rule) => rule.allowConfidential === true);
    if (!allowedConfidential) {
      return {
        allowed: false,
        reason: `Confidential text cannot fall back to ${input.toProvider} without an owner-approved rule allowing confidential routing.`,
      };
    }
    return { allowed: true, reason: "Owner-approved rule permits confidential fallback." };
  }
  if (!guardrails.requireApprovedFallbackRules) {
    return { allowed: true, reason: "Fallback rule check is disabled." };
  }
  if (!matches.length) {
    return {
      allowed: false,
      reason: `No owner-approved routing rule permits fallback to ${input.toProvider} for ${input.taskType}.`,
    };
  }
  return { allowed: true, reason: "Fallback permitted by owner-approved routing rule." };
}

/**
 * Create a ProviderBrainRuntime configured with Roadmap §2 defaults:
 * zero-spend until opt-in, owner-approved fallback rules, and confidential fallback block.
 */
export function createRoadmapAiHubRouter(input: {
  ownerId: string;
  adapters: Array<{ id: string; adapter: ProviderBrainAdapter }>;
  fallbacks: Record<string, string[]>;
  currency: string;
  dailyCeiling: number;
  paidProviders?: string[];
  guardrails?: AiHubGuardrails;
  permissionPolicy?: PermissionPolicy;
  timeZone?: string;
  now?: () => number;
}): ProviderBrainRuntime {
  const guardrails = input.guardrails ?? defaultAiHubGuardrails();
  return new ProviderBrainRuntime({
    ownerId: input.ownerId,
    adapters: input.adapters,
    fallbacks: input.fallbacks,
    currency: input.currency,
    dailyCeiling: input.dailyCeiling,
    paidProviders: input.paidProviders,
    permissionPolicy: input.permissionPolicy,
    timeZone: input.timeZone,
    now: input.now,
    enforceZeroSpendByDefault: guardrails.zeroSpendByDefault,
    paidOptInProviders: guardrails.paidOptInProviders,
    approvedFallbackRules: guardrails.approvedFallbackRules,
    requireApprovedFallbackRules: guardrails.requireApprovedFallbackRules,
    blockConfidentialFallbackWithoutApproval: guardrails.blockConfidentialFallback,
  });
}
