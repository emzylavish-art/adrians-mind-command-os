import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveActiveModelDisplay } from "./model-route-display.ts";
import type { ConsultModule } from "./model-consult.ts";

const modules: ConsultModule[] = [
  { id: "grok", label: "Grok", connected: true, routeKey: "xai:grok-4.5", cost: "paid-or-unknown" },
  { id: "openrouter", label: "OpenRouter", connected: true, routeKey: "openrouter:meta-llama/llama-3.3-70b-instruct:free", cost: "free" },
  { id: "ollama", label: "Local model", connected: true, routeKey: "ollama:qwen2.5:7b", cost: "local" },
];

test("direct OpenRouter remains OpenRouter instead of being labelled as Grok", () => {
  const result = resolveActiveModelDisplay({
    mode: "direct", consultModules: modules, consultModel: "grok", effectiveProvider: "openrouter",
    grokModel: "grok-4.5", modelTier: "Fast",
    providerOptions: [{ id: "openrouter", label: "OpenRouter · meta-llama/llama-3.3-70b-instruct:free" }],
    logicRoutes: [], providerModels: { openrouter: "meta-llama/llama-3.3-70b-instruct:free" },
  });
  assert.equal(result.directControlsModelLabel, "OpenRouter · meta-llama/llama-3.3-70b-instruct:free");
  assert.equal(result.controlsModelLabel, result.directControlsModelLabel);
  assert.equal(result.researchFreeOnly, true);
});

test("Orchestrator names the selected OpenRouter model and ignores the previous direct Grok route", () => {
  const result = resolveActiveModelDisplay({
    mode: "orchestrator", consultModules: modules, consultModel: "openrouter", effectiveProvider: "grok",
    grokModel: "grok-4.5", modelTier: "Fast",
    providerOptions: [{ id: "grok", label: "Grok" }, { id: "openrouter", label: "OpenRouter" }],
    logicRoutes: [], providerModels: { openrouter: "meta-llama/llama-3.3-70b-instruct:free" },
  });
  assert.equal(result.controlsModelLabel, "Orchestrator · OpenRouter · meta-llama/llama-3.3-70b-instruct:free");
  assert.equal(result.selectedOrchestratorModule?.id, "openrouter");
  assert.equal(result.researchFreeOnly, true);
  assert.doesNotMatch(result.controlsModelLabel, /Grok/);
});

test("local Orchestrator route is labelled Local and follows the selected local cost boundary", () => {
  const result = resolveActiveModelDisplay({
    mode: "orchestrator", consultModules: modules, consultModel: "ollama", effectiveProvider: "grok",
    grokModel: "grok-4.5", modelTier: "Fast",
    providerOptions: [{ id: "grok", label: "Grok" }], logicRoutes: [], providerModels: {},
  });
  assert.equal(result.controlsModelLabel, "Orchestrator · Local model · qwen2.5:7b");
  assert.equal(result.researchFreeOnly, true);
});
