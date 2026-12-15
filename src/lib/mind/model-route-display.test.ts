import assert from "node:assert/strict";
import test from "node:test";
import type { ConsultModule } from "./model-consult.ts";
import { resolveActiveModelDisplay } from "./model-route-display.ts";

const baseInput = {
  mode: "direct",
  consultModules: [] as ConsultModule[],
  consultModel: "",
  effectiveProvider: "grok",
  grokModel: "grok-3",
  modelTier: "standard",
  providerOptions: [{ id: "openai", label: "OpenAI" }],
  logicRoutes: [{ id: "logic-1", label: "Logic Router" }],
  providerModels: {} as Record<string, string | undefined>,
};

test("resolveActiveModelDisplay formats direct provider, logic fallback, and missing label", () => {
  const grok = resolveActiveModelDisplay(baseInput);
  assert.equal(grok.controlsModelLabel, "Grok · grok-3");
  assert.equal(grok.researchFreeOnly, false);

  const grokTier = resolveActiveModelDisplay({ ...baseInput, grokModel: null });
  assert.equal(grokTier.controlsModelLabel, "Grok · standard");

  const provider = resolveActiveModelDisplay({ ...baseInput, effectiveProvider: "openai" });
  assert.equal(provider.controlsModelLabel, "OpenAI");

  const logic = resolveActiveModelDisplay({ ...baseInput, effectiveProvider: "logic-1" });
  assert.equal(logic.controlsModelLabel, "Logic Router");

  const missing = resolveActiveModelDisplay({ ...baseInput, effectiveProvider: "unknown" });
  assert.equal(missing.controlsModelLabel, "Selected module unavailable");

  const freeSuffix = resolveActiveModelDisplay({
    ...baseInput,
    effectiveProvider: "openai",
    providerModels: { openai: "meta/llama:free" },
  });
  assert.equal(freeSuffix.researchFreeOnly, true);
});

test("resolveActiveModelDisplay formats orchestrator routes and free-only flags", () => {
  const modules = [
    { id: "openrouter", label: "OR", connected: true, cost: "free", routeKey: "openrouter:qwen/qwen3:free" },
    { id: "nemotron", label: "Nem", connected: true, cost: "free", routeKey: "nemotron:" },
    { id: "ollama", label: "Ollama", connected: true, cost: "local", routeKey: "ollama:llama3" },
    { id: "custom", label: "Custom Paid", connected: true, cost: "paid", routeKey: "custom:m1" },
    { id: "offline", label: "Offline", connected: false, cost: "free", routeKey: "offline:m1" },
  ] as unknown as ConsultModule[];

  const or = resolveActiveModelDisplay({ ...baseInput, mode: "orchestrator", consultModules: modules, consultModel: "openrouter" });
  assert.equal(or.controlsModelLabel, "Orchestrator · OpenRouter · qwen/qwen3:free");
  assert.equal(or.researchFreeOnly, true);

  const nem = resolveActiveModelDisplay({ ...baseInput, mode: "orchestrator", consultModules: modules, consultModel: "nemotron" });
  assert.equal(nem.controlsModelLabel, "Orchestrator · Nemotron · free model");
  assert.equal(nem.researchFreeOnly, true);

  const local = resolveActiveModelDisplay({ ...baseInput, mode: "orchestrator", consultModules: modules, consultModel: "ollama" });
  assert.equal(local.controlsModelLabel, "Orchestrator · Local model · llama3");
  assert.equal(local.researchFreeOnly, true);

  const paid = resolveActiveModelDisplay({ ...baseInput, mode: "orchestrator", consultModules: modules, consultModel: "custom" });
  assert.equal(paid.controlsModelLabel, "Orchestrator · Custom Paid");
  assert.equal(paid.researchFreeOnly, false);

  const disconnected = resolveActiveModelDisplay({ ...baseInput, mode: "orchestrator", consultModules: modules, consultModel: "offline" });
  assert.equal(disconnected.controlsModelLabel, "Orchestrator · Choose a connected model");
  assert.equal(disconnected.researchFreeOnly, false);
});
