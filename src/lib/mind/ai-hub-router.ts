/**
 * Server/Node-only Roadmap §2 AI Hub router factory.
 * Kept separate from ai-hub-policy.ts so browser components can import pure
 * policy types and guardrail helpers without pulling node:* modules from
 * provider-brain.ts into the client bundle.
 */

import { ProviderBrainRuntime, type PermissionPolicy, type ProviderBrainAdapter } from "./provider-brain.ts";
import { defaultAiHubGuardrails, type AiHubGuardrails } from "./ai-hub-policy.ts";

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
