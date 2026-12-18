import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  defaultAiHubGuardrails,
  evaluateFallbackRule,
  evaluateHubProvider,
  evaluateZeroSpend,
  parseAiHubGuardrails,
  verifiedModalities,
} from "./ai-hub-policy.ts";
import { createRoadmapAiHubRouter } from "./ai-hub-router.ts";
import { DryRunBrainAdapter } from "./provider-brain.ts";

describe("AI Hub policy (Roadmap §2)", () => {
  it("keeps Grok connected and reports a missing provider as unavailable", () => {
    const grok = evaluateHubProvider({ id: "grok", label: "xAI", hasKey: true, paid: false, selectedModel: "grok-4.3" });
    assert.equal(grok.available, true);
    assert.equal(grok.status, "connected");
    assert.match(grok.reason, /Grok remains connected/);

    const missing = evaluateHubProvider({ id: "openai", label: "OpenAI", hasKey: false, paid: true });
    assert.equal(missing.available, false);
    assert.equal(missing.status, "unavailable");
    assert.match(missing.reason, /missing/i);
  });

  it("does not mark vision, audio, or tools verified without a connection test", () => {
    const unverified = verifiedModalities({ testedAt: "2026-12-16T00:00:00.000Z", source: "catalogue", vision: true, audio: true, tools: true });
    assert.equal(unverified.vision, "unverified");
    assert.equal(unverified.audio, "unverified");
    assert.equal(unverified.tools, "unverified");

    const tested = verifiedModalities({ testedAt: "2026-12-16T00:00:00.000Z", source: "connection_test", vision: true, audio: false, tools: true });
    assert.equal(tested.vision, "verified");
    assert.equal(tested.audio, "unsupported");
    assert.equal(tested.tools, "verified");
  });

  it("keeps new paid providers in zero-spend until the owner opts in", () => {
    const guardrails = defaultAiHubGuardrails();
    assert.equal(evaluateZeroSpend(guardrails, { id: "anthropic", paid: true }).allowed, false);
    const optedIn = { ...guardrails, paidOptInProviders: ["anthropic"] };
    assert.equal(evaluateZeroSpend(optedIn, { id: "anthropic", paid: true }).allowed, true);
    assert.equal(evaluateHubProvider({ id: "anthropic", label: "Anthropic", hasKey: true, paid: true }, guardrails).status, "zero_spend");
  });

  it("blocks fallback without an approved rule and blocks confidential fallback unless explicitly allowed", () => {
    const guardrails = defaultAiHubGuardrails();
    assert.equal(evaluateFallbackRule(guardrails, { taskType: "chat", fromProvider: "grok", toProvider: "openai" }).allowed, false);

    const normalRule = {
      ...guardrails,
      approvedFallbackRules: [{ id: "r1", taskType: "chat", fromProvider: "grok", toProvider: "openai", approvedByOwner: true, allowConfidential: false }],
    };
    assert.equal(evaluateFallbackRule(normalRule, { taskType: "chat", fromProvider: "grok", toProvider: "openai", confidential: false }).allowed, true);
    assert.equal(evaluateFallbackRule(normalRule, { taskType: "chat", fromProvider: "grok", toProvider: "openai", confidential: true }).allowed, false);

    const confRule = {
      ...guardrails,
      approvedFallbackRules: [{ id: "r2", taskType: "chat", fromProvider: "grok", toProvider: "openai", approvedByOwner: true, allowConfidential: true }],
    };
    assert.equal(evaluateFallbackRule(confRule, { taskType: "chat", fromProvider: "grok", toProvider: "openai", confidential: true }).allowed, true);
  });

  it("enforces zero-spend, approved fallback rules, and confidential isolation inside ProviderRouter", async () => {
    const grokFail = new DryRunBrainAdapter({
      dispatch: { ok: false, failureType: "outage", cost: 0, currency: "USD", rawResponse: { text: "down" } },
    });
    const backup = new DryRunBrainAdapter({
      dispatch: { ok: true, cost: 0, currency: "USD", rawResponse: { text: "backup-ok" } },
    });

    const strictSystem = createRoadmapAiHubRouter({
      ownerId: "owner-1",
      adapters: [{ id: "grok", adapter: grokFail }, { id: "backup", adapter: backup }],
      fallbacks: { read: ["backup"] },
      currency: "USD",
      dailyCeiling: 10,
      paidProviders: ["backup"],
      guardrails: defaultAiHubGuardrails(),
    });
    await strictSystem.wakeAll();
    const blockedNoRule = await strictSystem.router.dispatch({
      ownerId: "owner-1",
      id: "t1",
      providerId: "grok",
      taskType: "read",
      prompt: "hello",
      riskTier: "low",
      sessionId: "s1",
      policyVersion: 1,
    });
    assert.notEqual(blockedNoRule.status, "completed");
    assert.equal(backup.calls, 0);

    const approvedRuleZeroSpend = createRoadmapAiHubRouter({
      ownerId: "owner-1",
      adapters: [{ id: "grok", adapter: grokFail }, { id: "backup", adapter: backup }],
      fallbacks: { read: ["backup"] },
      currency: "USD",
      dailyCeiling: 10,
      paidProviders: ["backup"],
      guardrails: {
        ...defaultAiHubGuardrails(),
        approvedFallbackRules: [{ id: "r1", taskType: "read", fromProvider: "grok", toProvider: "backup", approvedByOwner: true, allowConfidential: false }],
      },
    });
    await approvedRuleZeroSpend.wakeAll();
    const confidentialBlocked = await approvedRuleZeroSpend.router.dispatch({
      ownerId: "owner-1",
      id: "t2",
      providerId: "grok",
      taskType: "read",
      prompt: "confidential note",
      riskTier: "low",
      sessionId: "s1",
      policyVersion: 1,
      confidential: true,
    });
    assert.notEqual(confidentialBlocked.status, "completed");
    assert.equal(backup.calls, 0);

    const zeroSpendBlocked = await approvedRuleZeroSpend.router.dispatch({
      ownerId: "owner-1",
      id: "t3",
      providerId: "grok",
      taskType: "read",
      prompt: "non-confidential note",
      riskTier: "low",
      sessionId: "s1",
      policyVersion: 1,
    });
    assert.equal(zeroSpendBlocked.status, "blocked");
    assert.match(zeroSpendBlocked.reason ?? "", /zero-spend/i);
    assert.equal(backup.calls, 0);

    const optedInSystem = createRoadmapAiHubRouter({
      ownerId: "owner-1",
      adapters: [{ id: "grok", adapter: grokFail }, { id: "backup", adapter: backup }],
      fallbacks: { read: ["backup"] },
      currency: "USD",
      dailyCeiling: 10,
      paidProviders: ["backup"],
      guardrails: parseAiHubGuardrails(JSON.stringify({
        ...defaultAiHubGuardrails(),
        paidOptInProviders: ["backup"],
        approvedFallbackRules: [{ id: "r1", taskType: "read", fromProvider: "grok", toProvider: "backup", approvedByOwner: true, allowConfidential: false }],
      })),
    });
    await optedInSystem.wakeAll();
    const fellBack = await optedInSystem.router.dispatch({
      ownerId: "owner-1",
      id: "t4",
      providerId: "grok",
      taskType: "read",
      prompt: "non-confidential note",
      riskTier: "low",
      sessionId: "s1",
      policyVersion: 1,
    });
    assert.equal(fellBack.status, "completed");
    assert.equal(fellBack.providerId, "backup");
    assert.equal(backup.calls, 1);
  });
});
