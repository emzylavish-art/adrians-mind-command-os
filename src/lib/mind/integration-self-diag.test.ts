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

describe("collectSelfDiagnosticInput", () => {
  it("assembles evidence from wired readers and tolerates failing or absent ones", async () => {
    const { collectSelfDiagnosticInput } = await import("./integration-self-diag.ts");
    const ok = await collectSelfDiagnosticInput("owner", {
      connectorStatus: async (connector) => connector === "gmail"
        ? { state: "connected", authorization: "expired" as const, recovery: { status: "reconnect_required", detail: "Reconnect.", at: "2026-12-17T11:00:00Z" } }
        : { state: "not_configured" },
      providers: async () => [{ id: "openai", label: "OpenAI", hasKey: true, retryAt: "2026-12-17T12:30:00Z", lastError: "" }],
      mcpServers: async () => [{ id: "s1", label: "Saved server", kind: "http" as const, enabled: true }],
      browser: () => ({ workerConfigured: true, allowedActions: ["https://example.test"] }),
      openclaw: () => ({ configured: false }),
      now: NOW,
    });
    assert.equal(ok.connectors?.length, CONNECTOR_IDS.length);
    assert.equal(ok.connectors?.find((row) => row.connector === "gmail")?.status?.state, "connected");
    assert.equal(ok.providers?.[0]?.configured, true);
    assert.equal(ok.providers?.[0]?.retryAt, "2026-12-17T12:30:00Z");
    assert.equal(ok.mcp?.[0]?.kind, "http");
    assert.equal(ok.browser?.workerConfigured, true);
    assert.equal(ok.openclaw?.configured, false);
    assert.equal(ok.now, NOW);

    const report = buildSelfDiagnosticReport(ok);
    // A recorded reconnect requirement takes precedence over a time-derived expiry note.
    assert.equal(report.capabilities.find((cap) => cap.id === "oauth:gmail")?.blockedReason, "reconnect_required");
    assert.equal(report.capabilities.find((cap) => cap.id === "provider:openai")?.blockedReason, "rate_limited");
    assert.equal(report.capabilities.find((cap) => cap.id === "mcp:s1")?.blockedReason, "unverified");

    const failing = await collectSelfDiagnosticInput("owner", {
      connectorStatus: async () => { throw new Error("storage offline"); },
      providers: async () => { throw new Error("db offline"); },
      mcpServers: async () => { throw new Error("db offline"); },
      browser: () => { throw new Error("bad config"); },
      openclaw: () => { throw new Error("bad config"); },
      now: NOW,
    });
    assert.equal(failing.connectors?.every((row) => row.status === null), true);
    assert.deepEqual(failing.providers, []);
    assert.deepEqual(failing.mcp, []);
    assert.equal(failing.browser, null);
    assert.equal(failing.openclaw, null);

    const empty = await collectSelfDiagnosticInput("owner", {});
    assert.equal(empty.connectors?.length, CONNECTOR_IDS.length);
    assert.deepEqual(empty.providers, []);
    assert.equal(buildSelfDiagnosticReport(empty).anyOperational, false);
  });

  it("integration diagnostics server function is registered with an owner guard", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("./integration-diagnostics-fns.ts", import.meta.url), "utf8");
    assert.match(source, /createServerFn\(\{ method: "GET" \}\)/);
    assert.match(source, /\.middleware\(\[authMiddleware\]\)/);
    assert.match(source, /buildSelfDiagnosticReport/);
    assert.match(source, /context\.userId === "dev-user"/);
    for (const forbidden of ["executeCustomChat", "callConfiguredProvider", "routeSelectedModel", "discoverAiModels", "refreshEnvironmentModelCatalog"]) {
      assert.equal(source.includes(forbidden), false, `diagnostics must not call ${forbidden}`);
    }
  });
});

describe("provider circuit evidence", () => {
  it("marks an open circuit as a blocked reason and lets an elapsed one through", () => {
    const open = buildSelfDiagnosticReport({
      now: NOW,
      providers: [{ id: "openai", label: "OpenAI", configured: true }],
      providerCircuits: { openai: { state: "open", openUntil: "2026-12-17T12:05:00Z" } },
    });
    const cap = open.capabilities.find((item) => item.id === "provider:openai")!;
    assert.equal(cap.usable, false);
    assert.equal(cap.blockedReason, "circuit_open");
    assert.match(open.health.rows.find((row) => row.id === "provider:openai")!.note ?? "", /paused after repeated upstream failures/);

    const elapsed = buildSelfDiagnosticReport({
      now: NOW,
      providers: [{ id: "openai", label: "OpenAI", configured: true }],
      providerCircuits: { openai: { state: "open", openUntil: "2026-12-17T11:55:00Z" } },
    });
    assert.equal(elapsed.capabilities.find((item) => item.id === "provider:openai")!.blockedReason, null);

    const closed = buildSelfDiagnosticReport({
      now: NOW,
      providers: [{ id: "openai", label: "OpenAI", configured: true }],
      providerCircuits: { openai: { state: "closed", openUntil: null } },
    });
    assert.equal(closed.capabilities.find((item) => item.id === "provider:openai")!.usable, true);
  });
});

describe("integration circuit evidence", () => {
  it("marks OAuth renewal and MCP tool circuits as blocked reasons and lets elapsed cooldowns through", () => {
    const input = {
      now: NOW,
      connectors: [{ connector: "gmail" as const, label: "Gmail", status: { state: "connected", recovery: null } }],
      mcp: [{ id: "server-a", label: "Desk", kind: "http" as const, enabled: true, reachable: true, toolCount: 2 }],
    };
    const healthy = buildSelfDiagnosticReport(input);
    assert.equal(healthy.capabilities.find((item) => item.id === "oauth:gmail")!.usable, true);
    assert.equal(healthy.capabilities.find((item) => item.id === "mcp:server-a")!.usable, true);

    const open = buildSelfDiagnosticReport({
      ...input,
      integrationCircuits: {
        "oauth:gmail": { state: "open", openUntil: "2026-12-17T12:05:00Z" },
        "mcp:server-a": { state: "open", openUntil: "2026-12-17T12:05:00Z" },
      },
    });
    const gmail = open.capabilities.find((item) => item.id === "oauth:gmail")!;
    const mcp = open.capabilities.find((item) => item.id === "mcp:server-a")!;
    assert.equal(gmail.usable, false);
    assert.equal(gmail.blockedReason, "circuit_open");
    assert.equal(mcp.usable, false);
    assert.equal(mcp.blockedReason, "circuit_open");
    assert.ok((open.blockers.circuit_open ?? 0) >= 2);

    const elapsed = buildSelfDiagnosticReport({
      ...input,
      integrationCircuits: {
        "oauth:gmail": { state: "open", openUntil: "2026-12-17T11:55:00Z" },
        "mcp:server-a": { state: "open", openUntil: "2026-12-17T11:55:00Z" },
      },
    });
    assert.equal(elapsed.capabilities.find((item) => item.id === "oauth:gmail")!.usable, true);
    assert.equal(elapsed.capabilities.find((item) => item.id === "mcp:server-a")!.usable, true);

    // A disabled server still reports disabled rather than the circuit.
    const disabled = buildSelfDiagnosticReport({
      now: NOW,
      mcp: [{ id: "server-b", label: "Off", kind: "http", enabled: false, reachable: true, toolCount: 1 }],
      integrationCircuits: { "mcp:server-b": { state: "open", openUntil: "2026-12-17T12:05:00Z" } },
    });
    assert.equal(disabled.capabilities.find((item) => item.id === "mcp:server-b")!.blockedReason, "disabled");
  });

  it("reads owner-scoped OAuth and MCP breakers into the server-function report", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("./integration-diagnostics-fns.ts", import.meta.url), "utf8");
    assert.match(source, /":oauth:" \+ connector/);
    assert.match(source, /":mcp:" \+ server\.id/);
    assert.match(source, /integrationCircuits: Object\.entries\(integrationCircuits\)/);
    assert.match(source, /buildSelfDiagnosticReport\(\{ \.\.\.input, providerCircuits, integrationCircuits \}\)/);
  });
});

describe("browser action and origin honesty", () => {
  it("reports a missing origin allowlist separately from allowed actions", () => {
    const noOrigins = buildSelfDiagnosticReport({
      now: NOW,
      browser: { workerConfigured: true, reachable: true, allowedActions: ["follow"], allowedOrigins: [] },
    });
    const cap = noOrigins.capabilities.find((item) => item.id === "browser:managed")!;
    assert.equal(cap.usable, false);
    assert.equal(cap.blockedReason, "no_allowed_origins");

    const noActions = buildSelfDiagnosticReport({
      now: NOW,
      browser: { workerConfigured: true, reachable: true, allowedActions: [], allowedOrigins: ["https://example.test"] },
    });
    assert.equal(noActions.capabilities.find((item) => item.id === "browser:managed")!.blockedReason, "no_allowed_actions");

    const healthy = buildSelfDiagnosticReport({
      now: NOW,
      browser: { workerConfigured: true, reachable: true, allowedActions: ["follow"], allowedOrigins: ["https://example.test"] },
    });
    assert.equal(healthy.capabilities.find((item) => item.id === "browser:managed")!.blockedReason, null);

    // Without an origins list the pre-existing behaviour is unchanged.
    const legacy = buildSelfDiagnosticReport({
      now: NOW,
      browser: { workerConfigured: true, reachable: true, allowedActions: ["follow"] },
    });
    assert.equal(legacy.capabilities.find((item) => item.id === "browser:managed")!.blockedReason, null);
  });

  it("diagnostics wire real browser actions, separate origins, and an OpenClaw reader", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("./integration-diagnostics-fns.ts", import.meta.url), "utf8");
    assert.match(source, /allowedOrigins: \[\.\.\.config\.origins\]/);
    assert.match(source, /allowedActions: \[\s*"start",\s*"recover"/);
    assert.match(source, /openclaw: \(\) => \(\{/);
    assert.match(source, /configured: null/);
    assert.doesNotMatch(source, /OPENCLAW_GATEWAY_TOKEN/);
    assert.doesNotMatch(source, /allowedActions: \[\.\.\.config\.origins\]/);
  });
});

describe("openclaw tri-state configuration", () => {
  it("reports unverified rather than not_configured when the server cannot know", () => {
    const unknown = buildSelfDiagnosticReport({ now: NOW, openclaw: { configured: null } });
    const cap = unknown.capabilities.find((item) => item.id === "openclaw:local-bridge")!;
    assert.equal(cap.usable, false);
    assert.equal(cap.blockedReason, "unverified");

    const absent = buildSelfDiagnosticReport({ now: NOW, openclaw: { configured: false } });
    assert.equal(absent.capabilities.find((item) => item.id === "openclaw:local-bridge")!.blockedReason, "not_configured");

    const live = buildSelfDiagnosticReport({ now: NOW, openclaw: { configured: true, gatewayReachable: true } });
    assert.equal(live.capabilities.find((item) => item.id === "openclaw:local-bridge")!.usable, true);
  });
});

describe("browser worker circuit evidence", () => {
  it("marks a paused browser worker as circuit_open and lets an elapsed cooldown through", () => {
    const input = {
      now: NOW,
      browser: { workerConfigured: true, reachable: true, allowedActions: ["follow"], allowedOrigins: ["https://example.test"] },
    };
    const open = buildSelfDiagnosticReport({ ...input, integrationCircuits: { "browser:managed": { state: "open", openUntil: "2026-12-17T12:05:00Z" } } });
    const cap = open.capabilities.find((item) => item.id === "browser:managed")!;
    assert.equal(cap.usable, false);
    assert.equal(cap.blockedReason, "circuit_open");

    const elapsed = buildSelfDiagnosticReport({ ...input, integrationCircuits: { "browser:managed": { state: "open", openUntil: "2026-12-17T11:55:00Z" } } });
    assert.equal(elapsed.capabilities.find((item) => item.id === "browser:managed")!.blockedReason, null);

    const unconfigured = buildSelfDiagnosticReport({
      now: NOW,
      browser: { workerConfigured: false, allowedActions: [], allowedOrigins: [] },
      integrationCircuits: { "browser:managed": { state: "open", openUntil: "2026-12-17T12:05:00Z" } },
    });
    assert.equal(unconfigured.capabilities.find((item) => item.id === "browser:managed")!.blockedReason, "not_configured");
  });
});

describe("fleet Gmail and custom-connection circuit evidence", () => {
  it("exposes the fleet Gmail adapter as a capability that pauses when its breaker is open", () => {
    const connected = { connector: "gmail" as const, label: "Gmail", status: { state: "connected" as const } };
    const usable = report({ connectors: [connected] });
    const fleet = usable.capabilities.find((item) => item.id === "gmail:fleet-adapter")!;
    assert.equal(fleet.kind, "gmail-adapter");
    assert.equal(fleet.usable, true);
    assert.equal(fleet.blockedReason, null);

    const disconnected = report({ connectors: [{ connector: "gmail", label: "Gmail", status: { state: "not_connected" } }] });
    assert.equal(disconnected.capabilities.find((item) => item.id === "gmail:fleet-adapter")!.blockedReason, "not_connected");

    const paused = report({
      connectors: [connected],
      integrationCircuits: { "gmail:fleet-adapter": { state: "open", openUntil: "2026-12-17T12:05:00Z" } },
    });
    const pausedCap = paused.capabilities.find((item) => item.id === "gmail:fleet-adapter")!;
    assert.equal(pausedCap.usable, false);
    assert.equal(pausedCap.blockedReason, "circuit_open");
    const row = paused.health.rows.find((item) => item.id === "gmail:fleet-adapter")!;
    assert.match(row.note ?? "", /paused after repeated upstream failures/);

    const elapsed = report({
      connectors: [connected],
      integrationCircuits: { "gmail:fleet-adapter": { state: "open", openUntil: "2026-12-17T11:55:00Z" } },
    });
    assert.equal(elapsed.capabilities.find((item) => item.id === "gmail:fleet-adapter")!.usable, true);
  });

  it("does not claim a custom-connection surface unless its breaker proves calls are blocked", () => {
    assert.equal(report().capabilities.some((item) => item.id === "custom:connection"), false);
    const paused = report({ integrationCircuits: { "custom:connection": { state: "open", openUntil: "2026-12-17T12:05:00Z" } } });
    const cap = paused.capabilities.find((item) => item.id === "custom:connection")!;
    assert.equal(cap.kind, "custom-connection");
    assert.equal(cap.usable, false);
    assert.equal(cap.blockedReason, "circuit_open");
    const row = paused.health.rows.find((item) => item.id === "custom:connection")!;
    assert.match(row.note ?? "", /paused after repeated upstream failures/);
  });
});

describe("research search circuit evidence", () => {
  it("does not claim a research surface unless its breaker proves search is paused", () => {
    assert.equal(report().capabilities.some((item) => item.id === "research:search"), false);
    const paused = report({ integrationCircuits: { "research:search": { state: "open", openUntil: "2026-12-17T12:05:00Z" } } });
    const cap = paused.capabilities.find((item) => item.id === "research:search")!;
    assert.equal(cap.kind, "research-search");
    assert.equal(cap.usable, false);
    assert.equal(cap.blockedReason, "circuit_open");
    const row = paused.health.rows.find((item) => item.id === "research:search")!;
    assert.match(row.note ?? "", /paused after repeated upstream failures/);
    const elapsed = report({ integrationCircuits: { "research:search": { state: "open", openUntil: "2026-12-17T11:55:00Z" } } });
    assert.equal(elapsed.capabilities.some((item) => item.id === "research:search"), false);
  });
});

describe("voice circuit evidence", () => {
  it("only claims a paused voice surface while the breaker is open and unexpired", () => {
    assert.equal(report().capabilities.some((item) => item.id === "voice:xai"), false);
    const paused = report({ integrationCircuits: { "voice:xai": { state: "open", openUntil: "2026-12-17T12:05:00Z" } } });
    const cap = paused.capabilities.find((item) => item.id === "voice:xai")!;
    assert.equal(cap.kind, "voice");
    assert.equal(cap.usable, false);
    assert.equal(cap.blockedReason, "circuit_open");
    const row = paused.health.rows.find((item) => item.id === "voice:xai")!;
    assert.match(row.note ?? "", /paused after repeated upstream failures/);
    const elapsed = report({ integrationCircuits: { "voice:xai": { state: "open", openUntil: "2026-12-17T11:55:00Z" } } });
    assert.equal(elapsed.capabilities.some((item) => item.id === "voice:xai"), false);
  });
});

describe("github repository watch circuit evidence", () => {
  it("only claims a paused watch surface while the breaker is open and unexpired", () => {
    assert.equal(report().capabilities.some((item) => item.id === "github:repository-watch"), false);
    const paused = report({ integrationCircuits: { "github:repository-watch": { state: "open", openUntil: "2026-12-17T12:05:00Z" } } });
    const cap = paused.capabilities.find((item) => item.id === "github:repository-watch")!;
    assert.equal(cap.kind, "github-watch");
    assert.equal(cap.usable, false);
    assert.equal(cap.blockedReason, "circuit_open");
    const row = paused.health.rows.find((item) => item.id === "github:repository-watch")!;
    assert.match(row.note ?? "", /paused after repeated upstream failures/);
    const elapsed = report({ integrationCircuits: { "github:repository-watch": { state: "open", openUntil: "2026-12-17T11:55:00Z" } } });
    assert.equal(elapsed.capabilities.some((item) => item.id === "github:repository-watch"), false);
  });
});

describe("media storage circuit evidence", () => {
  it("only claims a paused storage surface while the breaker is open and unexpired", () => {
    assert.equal(report().capabilities.some((item) => item.id === "media:storage"), false);
    const paused = report({ integrationCircuits: { "media:storage": { state: "open", openUntil: "2026-12-17T12:05:00Z" } } });
    const cap = paused.capabilities.find((item) => item.id === "media:storage")!;
    assert.equal(cap.kind, "media-storage");
    assert.equal(cap.usable, false);
    assert.equal(cap.blockedReason, "circuit_open");
    const row = paused.health.rows.find((item) => item.id === "media:storage")!;
    assert.match(row.note ?? "", /paused after repeated upstream failures/);
    const elapsed = report({ integrationCircuits: { "media:storage": { state: "open", openUntil: "2026-12-17T11:55:00Z" } } });
    assert.equal(elapsed.capabilities.some((item) => item.id === "media:storage"), false);
  });
});

describe("vision and nuance circuit evidence", () => {
  it("only claims a paused vision surface while a vision breaker is open and unexpired", () => {
    assert.equal(report().capabilities.some((item) => item.id === "vision:analysis"), false);
    const paused = report({ integrationCircuits: { "vision:analysis": { state: "open", openUntil: "2026-12-17T12:05:00Z" } } });
    const cap = paused.capabilities.find((item) => item.id === "vision:analysis")!;
    assert.equal(cap.kind, "vision");
    assert.equal(cap.usable, false);
    assert.equal(cap.blockedReason, "circuit_open");
    const row = paused.health.rows.find((item) => item.id === "vision:analysis")!;
    assert.match(row.note ?? "", /paused after repeated upstream failures/);
    const elapsed = report({ integrationCircuits: { "vision:analysis": { state: "open", openUntil: "2026-12-17T11:55:00Z" } } });
    assert.equal(elapsed.capabilities.some((item) => item.id === "vision:analysis"), false);
  });

  it("only claims a paused nuance surface while the nuance breaker is open and unexpired", () => {
    assert.equal(report().capabilities.some((item) => item.id === "nuance:live"), false);
    const paused = report({ integrationCircuits: { "nuance:live": { state: "open", openUntil: "2026-12-17T12:05:00Z" } } });
    const cap = paused.capabilities.find((item) => item.id === "nuance:live")!;
    assert.equal(cap.kind, "nuance");
    assert.equal(cap.usable, false);
    assert.equal(cap.blockedReason, "circuit_open");
    const row = paused.health.rows.find((item) => item.id === "nuance:live")!;
    assert.match(row.note ?? "", /paused after repeated upstream failures/);
    const elapsed = report({ integrationCircuits: { "nuance:live": { state: "open", openUntil: "2026-12-17T11:55:00Z" } } });
    assert.equal(elapsed.capabilities.some((item) => item.id === "nuance:live"), false);
  });
});

describe("github skill source circuit evidence", () => {
  it("only claims a paused skill-source surface while the breaker is open and unexpired", () => {
    assert.equal(report().capabilities.some((item) => item.id === "github:skill-source"), false);
    const paused = report({ integrationCircuits: { "github:skill-source": { state: "open", openUntil: "2026-12-17T12:05:00Z" } } });
    const cap = paused.capabilities.find((item) => item.id === "github:skill-source")!;
    assert.equal(cap.kind, "github-watch");
    assert.equal(cap.usable, false);
    assert.equal(cap.blockedReason, "circuit_open");
    const row = paused.health.rows.find((item) => item.id === "github:skill-source")!;
    assert.match(row.note ?? "", /paused after repeated upstream failures/);
    const elapsed = report({ integrationCircuits: { "github:skill-source": { state: "open", openUntil: "2026-12-17T11:55:00Z" } } });
    assert.equal(elapsed.capabilities.some((item) => item.id === "github:skill-source"), false);
  });
});

describe("paperclip bridge circuit evidence", () => {
  it("only claims a paused paperclip surface while the breaker is open and unexpired", () => {
    assert.equal(report().capabilities.some((item) => item.id === "paperclip:snapshot"), false);
    const paused = report({ integrationCircuits: { "paperclip:snapshot": { state: "open", openUntil: "2026-12-17T12:05:00Z" } } });
    const cap = paused.capabilities.find((item) => item.id === "paperclip:snapshot")!;
    assert.equal(cap.kind, "paperclip-bridge");
    assert.equal(cap.usable, false);
    assert.equal(cap.blockedReason, "circuit_open");
    const row = paused.health.rows.find((item) => item.id === "paperclip:snapshot")!;
    assert.match(row.note ?? "", /paused after repeated upstream failures/);
    const elapsed = report({ integrationCircuits: { "paperclip:snapshot": { state: "open", openUntil: "2026-12-17T11:55:00Z" } } });
    assert.equal(elapsed.capabilities.some((item) => item.id === "paperclip:snapshot"), false);
  });
});

describe("notification delivery circuit evidence", () => {
  it("only claims a paused notification surface while delivery breakers are open and unexpired", () => {
    assert.equal(report().capabilities.some((item) => item.id === "notification:delivery"), false);
    const paused = report({ integrationCircuits: { "notification:delivery": { state: "open", openUntil: "2026-12-17T12:05:00Z" } } });
    const cap = paused.capabilities.find((item) => item.id === "notification:delivery")!;
    assert.equal(cap.kind, "notification");
    assert.equal(cap.usable, false);
    assert.equal(cap.blockedReason, "circuit_open");
    const row = paused.health.rows.find((item) => item.id === "notification:delivery")!;
    assert.match(row.note ?? "", /paused after repeated upstream failures/);
    const elapsed = report({ integrationCircuits: { "notification:delivery": { state: "open", openUntil: "2026-12-17T11:55:00Z" } } });
    assert.equal(elapsed.capabilities.some((item) => item.id === "notification:delivery"), false);
  });
});

describe("media generation circuit evidence", () => {
  it("only claims a paused media-generation surface while an imagine or video breaker is open and unexpired", () => {
    assert.equal(report().capabilities.some((item) => item.id === "media:generation"), false);
    const paused = report({ integrationCircuits: { "media:generation": { state: "open", openUntil: "2026-12-17T12:05:00Z" } } });
    const cap = paused.capabilities.find((item) => item.id === "media:generation")!;
    assert.equal(cap.kind, "media-generation");
    assert.equal(cap.usable, false);
    assert.equal(cap.blockedReason, "circuit_open");
    const row = paused.health.rows.find((item) => item.id === "media:generation")!;
    assert.match(row.note ?? "", /paused after repeated upstream failures/);
    const elapsed = report({ integrationCircuits: { "media:generation": { state: "open", openUntil: "2026-12-17T11:55:00Z" } } });
    assert.equal(elapsed.capabilities.some((item) => item.id === "media:generation"), false);
  });
});

describe("notion turn circuit evidence", () => {
  it("reports the built-in Notion turn as paused only while the owner breaker is open", async () => {
    const now = NOW;
    const openUntil = "2026-12-17T12:05:00Z";
    const paused = report({
      integrationCircuits: { "notion:turn": { state: "open", openUntil } },
    });
    const cap = paused.capabilities.find((entry) => entry.id === "notion:turn");
    assert.ok(cap, "paused notion turn capability present");
    assert.equal(cap?.usable, false);
    assert.equal(cap?.blockedReason, "circuit_open");
    assert.equal(paused.health.rows.some((row) => row.id === "notion:turn"), true, "catalogue carries the notion turn row");

    const expired = report({
      now,
      integrationCircuits: { "notion:turn": { state: "open", openUntil: "2026-12-17T11:59:00Z" } },
    });
    assert.equal(expired.capabilities.some((entry) => entry.id === "notion:turn"), false, "an expired openUntil is not reported paused");

    const closed = report({
      now,
      integrationCircuits: { "notion:turn": { state: "closed", openUntil: null } },
    });
    assert.equal(closed.capabilities.some((entry) => entry.id === "notion:turn"), false);
  });
});

describe("cross-provider failover readiness", () => {
  it("reports paused and usable chat providers honestly and never claims an automatic reroute", () => {
    const grok = { id: "grok", label: "xAI", configured: true, inferenceVerified: false } as const;
    const paused = report({
      providers: [{ ...grok }],
      providerCircuits: { grok: { state: "open", openUntil: "2026-12-17T12:05:00Z" } },
    });
    assert.deepEqual(paused.failover.pausedProviders, ["grok"]);
    assert.deepEqual(paused.failover.usableProviders, []);
    assert.equal(paused.failover.survivesOutage, false);
    assert.match(paused.failover.note, /Every chat provider is paused/);
    assert.match(paused.failover.note, /No automatic switch/);

    const survived = report({
      providers: [
        { ...grok },
        { id: "openrouter", label: "OpenRouter", configured: true, inferenceVerified: false } as const,
      ],
      providerCircuits: { grok: { state: "open", openUntil: "2026-12-17T12:05:00Z" } },
    });
    assert.deepEqual(survived.failover.pausedProviders, ["grok"]);
    assert.equal(survived.failover.usableProviders.includes("openrouter"), true);
    assert.equal(survived.failover.survivesOutage, true);
    assert.match(survived.failover.note, /nothing is rerouted automatically/);

    const calm = report({ providers: [{ ...grok }] });
    assert.equal(calm.failover.survivesOutage, false);
    assert.match(calm.failover.note, /failover was not needed/);
    assert.doesNotMatch(selfDiagnosticSummary(calm), /paused/);
    assert.match(selfDiagnosticSummary(survived), /Paused: grok/);
  });
});

describe("diagnostics oauth loop covers every connector", () => {
  it("iterates CONNECTOR_IDS instead of a fixed connector list so hyperbrowser is included", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("./integration-diagnostics-fns.ts", import.meta.url), "utf8");
    assert.match(source, /const \{ CONNECTOR_IDS \} = await import\("\.\/connectors\/store"\)/);
    assert.match(source, /for \(const connector of CONNECTOR_IDS\) \{/);
    assert.doesNotMatch(source, /for \(const connector of \["notion", "youtube"/);
  });
});

describe("kimi catalogue circuit evidence", () => {
  it("only claims a paused kimi catalogue surface while the breaker is open and unexpired", () => {
    assert.equal(report().capabilities.some((item) => item.id === "kimi:catalog"), false);
    const paused = report({ integrationCircuits: { "kimi:catalog": { state: "open", openUntil: "2026-12-17T12:05:00Z" } } });
    const cap = paused.capabilities.find((item) => item.id === "kimi:catalog")!;
    assert.equal(cap.kind, "kimi-catalog");
    assert.equal(cap.usable, false);
    assert.equal(cap.blockedReason, "circuit_open");
    const row = paused.health.rows.find((item) => item.id === "kimi:catalog")!;
    assert.match(row.note ?? "", /paused after repeated upstream failures/);
    const elapsed = report({ integrationCircuits: { "kimi:catalog": { state: "open", openUntil: "2026-12-17T11:55:00Z" } } });
    assert.equal(elapsed.capabilities.some((item) => item.id === "kimi:catalog"), false);
  });

  it("diagnostics snapshot the owner's kimi:plugins breaker into the kimi:catalog id", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("./integration-diagnostics-fns.ts", import.meta.url), "utf8");
    assert.match(source, /"owner:" \+ context\.userId \+ ":kimi:plugins"/);
    assert.match(source, /integrationCircuits\["kimi:catalog"\]/);
  });
});

describe("diagnostics reports unnamed owner-scoped breakers", () => {
  it("enumerates open owner keys and skips ones already named", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("./integration-diagnostics-fns.ts", import.meta.url), "utf8");
    assert.match(source, /sharedIntegrationCircuits\.openKeys\(\)/);
    assert.match(source, /key\.startsWith\(ownerPrefix\)/);
    assert.match(source, /integrationCircuits\["owner:" \+ short\]/);
    assert.match(source, /namedPrefixes\.some/);
  });
});

describe("diagnostics sweeps open owner-scoped provider breakers", () => {
  it("reads open provider keys so per-connection custom:<id> breakers surface", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("./integration-diagnostics-fns.ts", import.meta.url), "utf8");
    assert.match(source, /sharedProviderCircuits\.openKeys\(\)/);
    assert.match(source, /providerOwnerPrefix/);
  });
});

describe("diagnostics surface other process-wide integration breakers", () => {
  it("wires the ownerless collector so an open OAuth-exchange breaker is not invisible", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("./integration-diagnostics-fns.ts", import.meta.url), "utf8");
    assert.match(source, /collectProcessWideIntegrationCircuits\(sharedIntegrationCircuits\)/);
  });
});

describe("diagnostics surface process-wide catalogue breakers", () => {
  it("wires the process-wide catalogue collector into the diagnostics report", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("./integration-diagnostics-fns.ts", import.meta.url), "utf8");
    assert.match(source, /collectProcessWideCatalogCircuits\(sharedIntegrationCircuits\)/);
  });
});

describe("custom-connection surface follows the process-wide catalogue breakers", () => {
  it("pauses the custom-connection surface when a public catalogue breaker is open", () => {
    const base = report();
    assert.equal(base.capabilities.some((item) => item.id === "custom:connection"), false);
    const paused = report({ integrationCircuits: { "catalog:apis-guru": { state: "open", openUntil: "2026-12-17T12:05:00Z" } } });
    const cap = paused.capabilities.find((item) => item.id === "custom:connection")!;
    assert.equal(cap.usable, false);
    assert.equal(cap.blockedReason, "circuit_open");
    const row = paused.health.rows.find((item) => item.id === "custom:connection")!;
    assert.match(row.note ?? "", /paused after repeated upstream failures/);
  });
});

describe("ownerless process-wide breakers produce blocker rows", () => {
  it("maps an open OAuth-exchange breaker to a paused capability and circuit_open blocker", () => {
    const built = report({ integrationCircuits: { "oauth-exchange:gmail": { state: "open", openUntil: "2026-12-17T12:05:00Z" } } });
    const cap = built.capabilities.find((item) => item.id === "oauth-exchange:gmail");
    assert.ok(cap, "an open ownerless breaker must be a capability row");
    assert.equal(cap!.usable, false);
    assert.equal(cap!.blockedReason, "circuit_open");
    assert.ok((built.blockers.circuit_open ?? 0) >= 1);
    assert.equal(cap!.health, null, "an ownerless breaker is not backed by a catalogue row");
    assert.match(built.health.rows.find((row) => row.id === "oauth:gmail")?.note ?? "", /^$/);
  });

  it("names every non-excluded ownerless breaker kind and skips closed, elapsed or unrelated keys", () => {
    const open = report({
      integrationCircuits: {
        "google:userinfo": { state: "open", openUntil: "2026-12-17T12:05:00Z" },
        "oauth-register:hyperbrowser": { state: "open", openUntil: "2026-12-17T12:05:00Z" },
        "vision:screenshot": { state: "open", openUntil: "2026-12-17T12:05:00Z" },
        "voice-clone:xai:list": { state: "open", openUntil: "2026-12-17T12:05:00Z" },
        "account-mail:resend": { state: "open", openUntil: "2026-12-17T12:05:00Z" },
        "gate-identity:jwks": { state: "open", openUntil: "2026-12-17T12:05:00Z" },
        "oauth-exchange:github": { state: "open", openUntil: "2026-12-17T12:05:00Z" },
      },
    });
    for (const id of ["google:userinfo", "oauth-register:hyperbrowser", "vision:screenshot", "voice-clone:xai:list", "account-mail:resend", "gate-identity:jwks", "oauth-exchange:github"]) {
      const cap = open.capabilities.find((item) => item.id === id);
      assert.ok(cap, `missing paused capability for ${id}`);
      assert.equal(cap!.blockedReason, "circuit_open");
      assert.equal(cap!.kind, "process-wide-breaker");
    }
    const quiet = report({
      integrationCircuits: {
        "oauth-exchange:gmail": { state: "open", openUntil: "2026-12-17T11:55:00Z" },
        "voice-clone:xai:list": { state: "closed" },
        "owner:u:vision:screenshot": { state: "open", openUntil: "2026-12-17T12:05:00Z" },
      },
    });
    assert.equal(quiet.capabilities.some((item) => item.kind === "process-wide-breaker"), false, "elapsed, closed and owner-scoped keys are not promoted here");
  });
});
