import assert from "node:assert/strict";
import { test } from "node:test";
import { projectEnvironmentProviderRecords, projectMcpHealthRecords, projectProviderHealthRecords } from "./nexus-sources.server.ts";
import type { PublicAiProvider } from "../ai-provider-config.server.ts";
import type { PublicConnection } from "../custom-connection.ts";
import type { EnvironmentModelCatalog } from "../environment-model-catalog.ts";

test("provider projection separates saved credentials, catalogue and successful inference evidence", () => {
  const rows = [{
    id: "provider-groq",
    label: "My Groq",
    host: "api.groq.com",
    defaultModel: "llama-fixture",
    models: ["llama-fixture"],
    status: "catalogued",
    lastError: "",
    hasKey: true,
    catalogCheckedAt: "2026-12-11T10:00:00.000Z",
    inferenceVerifiedAt: null,
    modelProfiles: [{ id: "llama-fixture", inputModalities: ["text"], outputModalities: ["text"], contextTokens: 8192, promptPrice: null, completionPrice: null, supportsTools: true }],
  }, {
    id: "provider-openai",
    label: "Revoked key",
    host: "api.openai.com",
    defaultModel: "gpt-fixture",
    models: ["gpt-fixture"],
    status: "credentials_rejected",
    lastError: "Bearer DO_NOT_EXPOSE",
    hasKey: true,
    catalogCheckedAt: null,
    inferenceVerifiedAt: "2026-12-10T10:00:00.000Z",
    inferenceFailedAt: "2026-12-11T10:00:00.000Z",
    inferenceModel: "gpt-fixture",
    modelProfiles: [{ id: "gpt-fixture", inputModalities: ["text"], outputModalities: ["text"], contextTokens: 4096, promptPrice: null, completionPrice: null, supportsTools: false }],
  }, {
    id: "provider-billing",
    label: "Billing required",
    host: "api.groq.com",
    defaultModel: "llama-fixture",
    models: ["llama-fixture"],
    status: "billing_required",
    lastError: "Billing required",
    hasKey: true,
    inferenceVerifiedAt: null,
  }] as PublicAiProvider[];
  const result = projectProviderHealthRecords(rows);
  assert.equal(result.length, 3);
  assert.equal(result[0]?.state, "saved");
  assert.match(result[0]?.detail || "", /Credential saved; live readiness not implied/);
  assert.match(result[0]?.detail || "", /No confirmed successful inference receipt/);
  assert.match(result[0]?.detail || "", /Catalogue declares tool calling/);
  assert.equal(result[1]?.state, "attention");
  assert.match(result[1]?.detail || "", /Latest provider attempt failed after the last successful inference/);
  assert.equal(result[2]?.state, "attention");
  assert.match(result[2]?.detail || "", /Provider needs attention/);
  const serialized = JSON.stringify(result);
  assert.doesNotMatch(serialized, /DO_NOT_EXPOSE|api\.groq\.com|api\.openai\.com/);
});

test("MCP projection preserves discovery and explicit read-only state without claiming a live invocation", () => {
  const rows = [{
    id: "mcp-a",
    label: "Project Notion",
    kind: "mcp",
    host: "private.example.test",
    method: "MCP",
    auth: "bearer",
    hasToken: true,
    enabled: true,
    state: "ready",
    operations: [
      { name: "search_pages", description: "Search pages", compatible: true, inputSchema: { type: "object", properties: {}, required: [] }, annotations: { readOnlyHint: true } },
      { name: "create_page", description: "Create page", compatible: true, inputSchema: { type: "object", properties: {}, required: [] }, annotations: { readOnlyHint: false } },
    ],
    error: "https://private.example.test?token=DO_NOT_EXPOSE",
  }, {
    id: "mcp-b",
    label: "Expired connector",
    kind: "mcp",
    host: "other.example.test",
    method: "MCP",
    auth: "bearer",
    hasToken: true,
    enabled: true,
    state: "unauthorized",
    operations: [],
    error: "The server returned 401",
  }] as PublicConnection[];
  const result = projectMcpHealthRecords(rows);
  assert.equal(result.length, 2);
  assert.equal(result[0]?.state, "unknown");
  assert.equal(result[0]?.capabilities?.join(","), "search_pages");
  assert.match(result[0]?.detail || "", /previous discovery completed/);
  assert.match(result[0]?.detail || "", /invocation has not been verified/);
  assert.match(result[0]?.facts?.find(fact => fact.label === "Last invocation")?.value || "", /No invocation receipt/);
  assert.equal(result[1]?.state, "attention");
  const serialized = JSON.stringify(result);
  assert.doesNotMatch(serialized, /private\.example|other\.example|DO_NOT_EXPOSE/);
});

test("environment provider projection separates configuration, catalogue discovery and inference", () => {
  const rows = [{
    provider: "openai",
    configured: true,
    discoverySupported: true,
    state: "catalogued",
    models: ["gpt-fixture", "gpt-fixture-mini"],
    capabilities: {},
    checkedAt: "2026-12-11T11:00:00.000Z",
    expiresAt: "2026-12-12T11:00:00.000Z",
    error: null,
    inferenceVerified: false,
  }, {
    provider: "grok",
    configured: true,
    discoverySupported: true,
    state: "stale",
    models: ["grok-fixture"],
    capabilities: {},
    checkedAt: "2026-12-09T11:00:00.000Z",
    expiresAt: "2026-12-10T11:00:00.000Z",
    error: "DO_NOT_EXPOSE",
    inferenceVerified: false,
  }, {
    provider: "ollama",
    configured: false,
    discoverySupported: false,
    state: "unconfigured",
    models: [],
    capabilities: {},
    checkedAt: null,
    expiresAt: null,
    error: null,
    inferenceVerified: false,
  }] as EnvironmentModelCatalog[];
  const result = projectEnvironmentProviderRecords(rows);
  assert.equal(result.length, 3);
  assert.equal(result[0]?.state, "saved");
  assert.match(result[0]?.detail || "", /2 models listed/);
  assert.match(result[0]?.detail || "", /successful inference not verified/);
  assert.equal(result[1]?.state, "attention");
  assert.match(result[1]?.detail || "", /Catalogue stale/);
  assert.equal(result[2]?.state, "unavailable");
  assert.match(result[2]?.facts?.find(fact => fact.label === "Successful inference")?.value || "", /Not verified/);
  const serialized = JSON.stringify(result);
  assert.doesNotMatch(serialized, /DO_NOT_EXPOSE|secret|api\.openai\.com/);
});
