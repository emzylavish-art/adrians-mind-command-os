import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import {
  buildHubProviderStatuses,
  checkAiHubFallbackPolicy,
  checkAiHubZeroSpendForProvider,
  loadAiHubGuardrails,
  resolveAiHubBuildTarget,
  saveAiHubGuardrails,
  setAiHubGuardrailsDirectory,
} from "./ai-hub-policy.server.ts";
import { setPermissionCenterDirectory } from "./permission-center.server.ts";

let tempDirs: string[] = [];
function makeTemp(): string {
  const dir = mkdtempSync(join(tmpdir(), "ai-hub-srv-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  setAiHubGuardrailsDirectory(null);
  setPermissionCenterDirectory(null);
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  tempDirs = [];
});

describe("AI Hub server guardrails and unified router status", () => {
  it("reports missing providers as unavailable, keeps Grok connected, and keeps unverified modalities unverified", () => {
    setAiHubGuardrailsDirectory(makeTemp());
    const statuses = buildHubProviderStatuses("owner-1", [], { XAI_API_KEY: "xai-test-key" });
    const grok = statuses.find((p) => p.id === "grok");
    const openai = statuses.find((p) => p.id === "openai");
    assert.ok(grok);
    assert.ok(openai);
    assert.equal(grok.available, true);
    assert.equal(grok.status, "connected");
    assert.equal(grok.capabilities.vision, "unverified");
    assert.equal(grok.capabilities.audio, "unverified");
    assert.equal(grok.capabilities.tools, "unverified");
    assert.equal(openai.available, false);
    assert.equal(openai.status, "unavailable");
  });

  it("persists zero-spend opt-ins and approved fallback rules while refusing non-owner edits", async () => {
    setAiHubGuardrailsDirectory(makeTemp());
    setPermissionCenterDirectory(makeTemp());

    const refused = await saveAiHubGuardrails("owner-2", { version: 1, zeroSpendByDefault: false }, { actor: "eve", recordPermission: false });
    assert.equal(refused.ok, false);

    assert.equal(checkAiHubZeroSpendForProvider("owner-2", { id: "custom:p1", paid: true }).allowed, false);
    assert.equal(checkAiHubFallbackPolicy("owner-2", { taskType: "chat", fromProvider: "grok", toProvider: "openai", confidential: true }).allowed, false);

    const saved = await saveAiHubGuardrails("owner-2", {
      version: 1,
      zeroSpendByDefault: true,
      paidOptInProviders: ["custom:p1"],
      requireApprovedFallbackRules: true,
      blockConfidentialFallback: true,
      approvedFallbackRules: [
        { id: "r1", taskType: "chat", fromProvider: "grok", toProvider: "openai", approvedByOwner: true, allowConfidential: false },
      ],
    }, { actor: "owner", recordPermission: false });
    assert.equal(saved.ok, true);
    assert.equal(loadAiHubGuardrails("owner-2").paidOptInProviders.includes("custom:p1"), true);
    assert.equal(checkAiHubZeroSpendForProvider("owner-2", { id: "custom:p1", paid: true }).allowed, true);
    assert.equal(checkAiHubFallbackPolicy("owner-2", { taskType: "chat", fromProvider: "grok", toProvider: "openai", confidential: false }).allowed, true);
    assert.equal(checkAiHubFallbackPolicy("owner-2", { taskType: "chat", fromProvider: "grok", toProvider: "openai", confidential: true }).allowed, false);
  });

  it("resolves the Build Engine route through the unified AI Hub router", async () => {
    setAiHubGuardrailsDirectory(makeTemp());
    const connected = await resolveAiHubBuildTarget("owner-3", { XAI_API_KEY: "xai-key-present" });
    assert.equal(connected.routerChecked, true);
    assert.equal(connected.available, true);
    assert.equal(connected.status, "connected");
    assert.equal(connected.baseUrl, "https://api.x.ai/v1");

    const missing = await resolveAiHubBuildTarget("owner-3", {});
    assert.equal(missing.routerChecked, true);
    assert.equal(missing.available, false);
    assert.equal(missing.status, "unavailable");
  });
});
