import assert from "node:assert/strict";
import { test } from "node:test";
import { providerInventory } from "./provider-inventory.ts";
import type { EnvironmentModelCatalog } from "./environment-model-catalog.ts";
import type { UsageEntry } from "./types.ts";

test("configured and listed models keep adapter and exact execution evidence separate", () => {
  const catalog: EnvironmentModelCatalog = {
    provider: "gemini", state: "catalogued", configured: true, discoverySupported: true, checkedAt: "2026-11-27", expiresAt: "2026-11-28", error: null, inferenceVerified: false,
    models: ["fixture-model", "other-model"], capabilities: { "fixture-model": { imageInput: "unsupported", source: "catalogue", reasoningLevels: [] } },
  };
  const answer: UsageEntry = { id: "answer", stage: "answer", chatId: "chat", at: "2026-11-27", provider: "Gemini", model: "other-model", requestId: "fixture-receipt", promptTokens: null, completionTokens: null, kind: "actual", outcome: "completed", providerDispatch: "sent" };
  const input = { catalogs: [catalog], configured: { grok: true }, choices: [{ id: "gemini", enabled: true }], custom: [], selected: "gemini", models: { gemini: "fixture-model" }, usage: [answer] };
  const now = Date.parse("2026-11-27T18:00:00Z");
  const gemini = (value: typeof input, point = now) => providerInventory(value, point).find(item => item.id === "gemini")!;
  const row = gemini(input);
  assert.equal(row.configuration, "Configured");
  assert.equal(row.selection, "Selected for Chat");
  assert.equal(row.discovery, "2 listed models");
  assert.equal(row.capabilities.Vision, "Unsupported");
  assert.equal(row.capabilities["Realtime audio"], "Unsupported");
  assert.match(row.evidence, /No confirmed/);
  const exact = { ...answer, model: "fixture-model" };
  assert.match(gemini({ ...input, usage: [exact] }).evidence, /Confirmed answer receipt · fixture-model/);
  assert.match(gemini({ ...input, usage: [{ ...exact, requestId: null }] }).evidence, /No confirmed/);
  assert.equal(gemini({ ...input, choices: [] }).selection, "Selected route unavailable");
  assert.equal(gemini(input, now + 24 * 60 * 60 * 1_000).discovery, "Catalogue stale");
});

test("custom provider tool capability follows the selected model catalogue", () => {
  const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const toolModel = { id: "vendor/tool-model:free", inputModalities: ["text"], outputModalities: ["text"], contextTokens: 8192, promptPrice: 0, completionPrice: 0, supportsTools: true };
  const noToolsModel = { ...toolModel, id: "vendor/text-only:free", supportsTools: false };
  const base = {
    catalogs: [], configured: {}, selected: `custom:${id}:vendor%2Ftool-model%3Afree`,
    models: {}, choices: [{ id: `custom:${id}:vendor%2Ftool-model%3Afree`, enabled: true }],
    custom: [{
      id, label: "Saved OpenRouter", hasKey: true, status: "catalogued",
      models: [toolModel.id, noToolsModel.id], defaultModel: toolModel.id,
      modelProfiles: [toolModel, noToolsModel],
    }],
    usage: [],
  };
  const row = providerInventory(base).find(item => item.id === `custom:${id}`)!;
  assert.equal(row.selection, "Selected for Chat");
  assert.equal(row.capabilities.Tools, "Implemented");
  const textOnly = providerInventory({ ...base, selected: `custom:${id}:vendor%2Ftext-only%3Afree` })
    .find(item => item.id === `custom:${id}`)!;
  assert.equal(textOnly.capabilities.Tools, "Unsupported");
});

test("native provider Tools status comes from the selected model's catalogue capability", () => {
  const catalog: EnvironmentModelCatalog = {
    provider: "grok", state: "catalogued", configured: true, discoverySupported: true,
    checkedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
    error: null, inferenceVerified: false,
    models: ["grok-tools", "grok-text"],
    capabilities: {
      "grok-tools": { imageInput: "unknown", source: "unknown", reasoningLevels: [], supportsTools: true },
      "grok-text": { imageInput: "unknown", source: "unknown", reasoningLevels: [], supportsTools: false },
    },
  };
  const base = {
    catalogs: [catalog], configured: { grok: true }, selected: "grok",
    models: { grok: "grok-tools" }, choices: [{ id: "grok", enabled: true }],
    custom: [], usage: [],
  };
  assert.equal(providerInventory(base).find(row => row.id === "grok")?.capabilities.Tools, "Implemented");
  assert.equal(providerInventory({ ...base, models: { grok: "grok-text" } }).find(row => row.id === "grok")?.capabilities.Tools, "Unsupported");
  assert.equal(providerInventory({ ...base, catalogs: [{ ...catalog, capabilities: {} }] }).find(row => row.id === "grok")?.capabilities.Tools, "Unconfirmed");

test("Groq has a separate inventory row with model-specific capability evidence", () => {
  const catalog: EnvironmentModelCatalog = {
    provider: "groq", state: "catalogued", configured: true, discoverySupported: true,
    checkedAt: "2026-12-11T00:00:00.000Z", expiresAt: "2026-12-12T00:00:00.000Z",
    error: null, inferenceVerified: false, models: ["llama-fixture"],
    capabilities: { "llama-fixture": { imageInput: "unsupported", source: "catalogue", reasoningLevels: [], supportsTools: true } },
  };
  const row = providerInventory({
    catalogs: [catalog], configured: { groq: true }, selected: "groq",
    models: { groq: "llama-fixture" }, choices: [{ id: "groq", enabled: true }],
    custom: [], usage: [],
  }).find(item => item.id === "groq")!;
  assert.equal(row.label, "Groq");
  assert.equal(row.configuration, "Configured");
  assert.equal(row.discovery, "1 listed models");
  assert.equal(row.selection, "Selected for Chat");
  assert.equal(row.capabilities.Tools, "Implemented");
  assert.equal(row.capabilities.Vision, "Unsupported");
  assert.equal(row.capabilities["Realtime audio"], "Unsupported");
  assert.match(row.evidence, /No confirmed answer receipt/);
});

});
