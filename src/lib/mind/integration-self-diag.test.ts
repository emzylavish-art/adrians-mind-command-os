import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CONNECTOR_IDS } from "./connectors/store.ts";
import { buildSelfDiagnosticReport, selfDiagnosticSummary, type SelfDiagnosticInput } from "./integration-self-diag.ts";

const NOW = Date.parse("2026-12-17T12:00:00Z");

function report(input: SelfDiagnosticInput = {}) {
  return buildSelfDiagnosticReport({ ...input, now: NOW });
}

describe("integration self-diagnostics", () => {
  it("defaults to every OAuth connector as an unusable capability without inventing health", () => {
    const built = report();
    const connectorCaps = built.capabilities.filter((capability) => capability.kind === "oauth-connector");
    assert.equal(connectorCaps.length, CONNECTOR_IDS.length);
    for (const connector of CONNECTOR_IDS) {
      const cap = connectorCaps.find((item) => item.id === `oauth:${connector}`);
      assert.ok(cap, `missing capability for ${connector}`);
      assert.equal(cap!.usable, false);
      assert.equal(cap!.blockedReason, "not_configured");
      assert.equal(cap!.health, "implemented");
      assert.equal(cap!.nextEvidence, "configured");
    }
    assert.equal(built.anyOperational, false);
    assert.equal(built.health.counts.implemented > 0, true);
    const serialized = JSON.stringify(built);
    for (const field of ["access_token", "refresh_token", "accessTokenEnc", "client_secret", "authorization:"]) {
      assert.equal(serialized.includes(field), false, `report must not carry ${field}`);
    }
  });

  it("never marks a saved authorization as usable or authenticated without provider evidence", () => {
    const built = report({
      connectors: [
        { connector: "gmail", label: "Gmail", status: { state: "connected", detail: "Connected." } },
      ],
    });
    const gmail = built.capabilities.find((item) => item.id === "oauth:gmail")!;
    assert.equal(gmail.usable, true, "a saved connected grant may be opened");
    assert.equal(gmail.health, "configured", "a saved grant is configured, not authenticated");
    assert.equal(gmail.nextEvidence, "authenticated");
    const row = built.health.rows.find((item) => item.id === "oauth:gmail")!;
    assert.notEqual(row.reached, "authenticated");
    assert.equal(row.levels.authenticated, "unknown");
    const fleet = built.health.rows.find((item) => item.id === "gmail:fleet-adapter")!;
    assert.equal(fleet.reached, "configured");
    assert.equal(fleet.blockedAt, "authenticated");
  });

  it("blocks capabilities on recorded expiry, reconnect, revocation and restriction", () => {
    const built = report({
      connectors: [
        { connector: "github", label: "GitHub", status: { state: "connected", authorization: "expired" } },
        { connector: "gmail", label: "Gmail", status: { state: "connected", recovery: { status: "reconnect_required" } } },
        { connector: "slack", label: "Slack", status: { state: "not_connected", recovery: { status: "revocation_unknown" } } },
        { connector: "notion", label: "Notion", status: { state: "not_configured" } },
      ],
      providers: [
        { id: "openai", label: "OpenAI", configured: true, restriction: "credentials_rejected" },
        { id: "gemini", label: "Gemini", configured: true, retryAt: "2026-12-17T12:30:00Z" },
        { id: "openrouter", label: "OpenRouter", configured: true, retryAt: "2026-12-17T11:00:00Z" },
        { id: "custom", label: "Custom", configured: false },
        { id: "grok", label: "xAI", configured: null },
      ],
    });
    const reasons = Object.fromEntries(built.capabilities.map((item) => [item.id, item.blockedReason]));
    assert.equal(reasons["oauth:github"], "authorization_expired");
    assert.equal(reasons["oauth:gmail"], "reconnect_required");
    assert.equal(reasons["oauth:slack"], "revocation_unknown");
    assert.equal(reasons["oauth:notion"], "not_configured");
    assert.equal(reasons["provider:openai"], "credentials_rejected");
    assert.equal(reasons["provider:gemini"], "rate_limited");
    assert.equal(reasons["provider:openrouter"], null, "an elapsed retry window no longer blocks");
    assert.equal(reasons["provider:custom"], "not_configured");
    assert.equal(reasons["provider:grok"], "configuration_unknown");
    const openai = built.health.rows.find((row) => row.id === "provider:openai")!;
    assert.equal(openai.levels.authenticated, "unproven");
    assert.equal(built.capabilities.find((item) => item.id === "provider:openrouter")!.usable, true);
  });

  it("promotes a provider only with recorded inference evidence inside the freshness window", () => {
    const fresh = report({
      providers: [{ id: "openai", label: "OpenAI", configured: true, inferenceVerified: true, verifiedAt: "2026-12-17T11:00:00Z" }],
    });
    const freshRow = fresh.health.rows.find((row) => row.id === "provider:openai")!;
    assert.equal(freshRow.reached, "operational");
    assert.equal(fresh.anyOperational, true);
    assert.equal(fresh.capabilities.find((item) => item.id === "provider:openai")!.usable, true);

    const stale = report({
      providers: [{ id: "openai", label: "OpenAI", configured: true, inferenceVerified: true, verifiedAt: "2026-12-10T11:00:00Z" }],
    });
    const staleRow = stale.health.rows.find((row) => row.id === "provider:openai")!;
    assert.notEqual(staleRow.reached, "operational");
    assert.equal(stale.anyOperational, false);
    assert.ok(stale.health.stale.includes("provider:openai"));
  });

  it("treats MCP registry entries as unverified until a bounded check answered", () => {
    const built = report({
      mcp: [
        { id: "server-a", label: "Saved remote", kind: "http", enabled: true },
        { id: "server-b", label: "Reached remote", kind: "http", enabled: true, reachable: true, toolCount: 2 },
        { id: "server-c", label: "Broken remote", kind: "http", enabled: true, reachable: false, error: "refused" },
        { id: "server-d", label: "Disabled remote", kind: "http", enabled: false },
        { id: "server-e", label: "Empty remote", kind: "http", enabled: true, reachable: true, toolCount: 0 },
        { id: "builtin", label: "Built-in MCP", kind: "builtin", enabled: true },
      ],
    });
    const byId = Object.fromEntries(built.capabilities.map((item) => [item.id, item.blockedReason]));
    assert.equal(byId["mcp:server-a"], "unverified");
    assert.equal(byId["mcp:server-b"], null);
    assert.equal(byId["mcp:server-c"], "server_error");
    assert.equal(byId["mcp:server-d"], "disabled");
    assert.equal(byId["mcp:server-e"], "no_tools");
    assert.equal(byId["mcp:builtin"], null);
    assert.equal(built.health.rows.find((row) => row.id === "mcp:registry")!.levels.authenticated, "unproven");
    assert.equal(built.health.rows.find((row) => row.id === "mcp:server-b"), undefined, "server ids are not catalogue ids");
  });

  it("reports the managed browser and OpenClaw bridge only from their own evidence", () => {
    const built = report({
      browser: { workerConfigured: true, reachable: true, readOnlySucceeded: { at: "2026-12-17T11:30:00Z" }, allowedActions: ["open"] },
      openclaw: { configured: true, gatewayReachable: true, lastRunSucceededAt: "2026-12-16T10:00:00Z" },
    });
    assert.equal(built.capabilities.find((item) => item.id === "browser:managed")!.usable, true);
    assert.equal(built.capabilities.find((item) => item.id === "openclaw:local-bridge")!.usable, true);
    assert.equal(built.health.rows.find((row) => row.id === "browser:managed")!.reached, "operational");
    assert.equal(built.health.rows.find((row) => row.id === "openclaw:local-bridge")!.reached, "tested");
    assert.equal(built.anyOperational, true);

    const blocked = report({
      browser: { workerConfigured: true, reachable: null, allowedActions: ["open"] },
      openclaw: { configured: true, gatewayReachable: false },
    });
    assert.equal(blocked.capabilities.find((item) => item.id === "browser:managed")!.blockedReason, "unverified");
    assert.equal(blocked.capabilities.find((item) => item.id === "openclaw:local-bridge")!.blockedReason, "gateway_unreachable");
    assert.equal(blocked.anyOperational, false);

    const unconfigured = report({
      browser: { workerConfigured: false, allowedActions: [] },
      openclaw: { configured: false },
    });
    assert.equal(unconfigured.capabilities.find((item) => item.id === "browser:managed")!.blockedReason, "not_configured");
    assert.equal(unconfigured.capabilities.find((item) => item.id === "openclaw:local-bridge")!.blockedReason, "not_configured");
  });

  it("promotes a connector to operational only with explicit fresh operation evidence", () => {
    const withEvidence = report({
      connectors: [{
        connector: "github", label: "GitHub",
        status: { state: "connected" },
        authenticated: true,
        tested: true,
        operational: { succeeded: true, at: "2026-12-17T11:45:00Z" },
      }],
    });
    const row = withEvidence.health.rows.find((item) => item.id === "oauth:github")!;
    assert.equal(row.reached, "operational");
    assert.equal(withEvidence.anyOperational, true);

    const staleEvidence = report({
      connectors: [{
        connector: "github", label: "GitHub",
        status: { state: "connected" },
        authenticated: true,
        tested: true,
        operational: { succeeded: true, at: "2026-12-01T11:45:00Z" },
      }],
    });
    assert.notEqual(staleEvidence.health.rows.find((item) => item.id === "oauth:github")!.reached, "operational");
    assert.equal(staleEvidence.anyOperational, false);
  });

  it("summary is one secret-free line with usable counts and blocker reasons", () => {
    const built = report({
      connectors: [{ connector: "gmail", label: "Gmail", status: { state: "connected" } }],
      mcp: [{ id: "server-a", label: "Saved remote", kind: "http", enabled: true }],
    });
    const summary = selfDiagnosticSummary(built);
    assert.match(summary, /integration capability surface\(s\) usable right now/);
    assert.match(summary, /unverified=/);
    assert.match(summary, /Operational evidence: none/);
    assert.equal(summary.includes("token"), false);
    assert.equal(summary.split("\n").length, 1);
  });

  it("is total for malformed optional input and never throws", () => {
    const built = buildSelfDiagnosticReport({
      now: NOW,
      connectors: [{ connector: "gmail", label: "Gmail", status: null }],
      providers: [{ id: "x", label: "X", configured: true, retryAt: "not-a-date", verifiedAt: "not-a-date", inferenceVerified: true }],
      mcp: [{ id: "", label: "", kind: "http", enabled: true, toolCount: null }],
      browser: null,
      openclaw: null,
    });
    assert.equal(built.capabilities.some((item) => item.id === "oauth:gmail"), true);
    assert.equal(built.capabilities.find((item) => item.id === "provider:x")!.usable, true);
    assert.equal(built.capabilities.find((item) => item.id === "mcp:")!.blockedReason, "unverified");
    assert.equal(Number.isFinite(Date.parse(built.generatedAt)), true);
  });
});
