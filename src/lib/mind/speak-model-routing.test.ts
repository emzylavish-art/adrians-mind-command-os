import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applySpeakModelSelection,
  buildSpeakModelRouting,
  type SpeakModelChoice,
} from "./speak-model-routing.ts";
import type { EnvironmentModelCatalog } from "./environment-model-catalog.ts";

const freeModel = "nvidia/nemotron-3.5-lightning:free";
const catalog: EnvironmentModelCatalog = {
  provider: "openrouter",
  configured: true,
  discoverySupported: true,
  state: "catalogued",
  models: [freeModel],
  capabilities: {
    [freeModel]: {
      imageInput: "unsupported",
      source: "catalogue",
      reasoningLevels: [],
      supportsTools: true,
    },
  },
  checkedAt: "2026-12-11T12:00:00.000Z",
  expiresAt: "2026-12-12T12:00:00.000Z",
  error: null,
  inferenceVerified: false,
};

describe("Speak answer routing", () => {
  it("builds exact model choices and keeps speech input/output separate", () => {
    const routing = buildSpeakModelRouting({
      logicRoutes: [
        { id: "astra", label: "Astra", model: "astra-model", ready: true, reason: "Ready" },
        { id: "sol", label: "Sol", model: null, ready: false, reason: "SOL_API_KEY is missing" },
      ],
      providerOptions: [
        { id: "grok", label: "Grok", enabled: true },
        { id: "openrouter", label: "OpenRouter", enabled: true },
        { id: "nemotron", label: "Nemotron", enabled: true },
        { id: "custom:provider:model", label: "Saved model", enabled: true },
      ],
      catalogs: [catalog],
      effectiveProvider: "openrouter",
      modelTier: "Auto",
      grokModel: null,
      providerModels: { openrouter: freeModel },
      voiceStages: { inputProvider: "handy", outputProvider: "browser" },
      grokConfigured: true,
      liveProviders: { openai: true },
      customProviders: [],
      freeOnly: false,
    });

    assert.equal(routing.selectedModel, `openrouter::${encodeURIComponent(freeModel)}`);
    assert.ok(routing.modelChoices.some((choice) => choice.id === "logic::astra" && choice.enabled));
    assert.ok(routing.modelChoices.some((choice) => choice.id === "logic::sol" && !choice.enabled));
    assert.ok(routing.modelChoices.some((choice) => choice.id === "grok::tier"));
    assert.ok(routing.modelChoices.some((choice) => choice.id === "nemotron"));
    assert.ok(routing.modelChoices.some((choice) => choice.id === "custom:provider:model"));
    const modelChoice = routing.modelChoices.find((choice) => choice.id === routing.selectedModel);
    assert.match(modelChoice?.reason ?? "", /Tool-capable model listed/);
    assert.equal(routing.inputLabel, "Local Handy");
    assert.equal(routing.outputLabel, "Browser speech");
  });

  it("routes a Speak logic selection to the active bot without changing the global route", () => {
    const state = { bot: "", global: "", grok: "unchanged", notice: "", cleared: 0 };
    applySpeakModelSelection("logic::sol", {
      choices: [{ id: "logic::sol", label: "Sol · connected", enabled: true }],
      isBotChat: true,
      clearProviderFailure: () => { state.cleared++; },
      setNotice: (message) => { state.notice = message; },
      setLogicRoute: (route) => { state.global = route; },
      setProviderChoice: (provider) => { state.global = provider; },
      setBotProvider: (provider) => { state.bot = provider; },
      setGrokModel: (model) => { state.grok = model ?? ""; },
      setProviderModel: () => {},
    });

    assert.equal(state.bot, "sol");
    assert.equal(state.global, "");
    assert.equal(state.grok, "unchanged");
    assert.equal(state.cleared, 1);
    assert.match(state.notice, /next voice turn/);
  });

  it("applies the exact selected OpenRouter model without provider substitution", () => {
    const state = { provider: "", model: "", notice: "" };
    const choiceId = `openrouter::${encodeURIComponent(freeModel)}`;
    applySpeakModelSelection(choiceId, {
      choices: [{ id: choiceId, label: `OpenRouter · ${freeModel}`, enabled: true }],
      isBotChat: false,
      clearProviderFailure: () => {},
      setNotice: (message) => { state.notice = message; },
      setLogicRoute: () => {},
      setProviderChoice: (provider) => { state.provider = provider; },
      setBotProvider: () => {},
      setGrokModel: () => {},
      setProviderModel: (provider, model) => { state.provider = provider; state.model = model; },
    });

    assert.equal(state.provider, "openrouter");
    assert.equal(state.model, freeModel);
    assert.match(state.notice, /exact provider\/model route/);
  });

  it("keeps an unavailable selected option and performs no state changes", () => {
    let changed = false;
    let notice = "";
    const choices: SpeakModelChoice[] = [{ id: "logic::luna", label: "Luna", enabled: false, reason: "LUNA_API_KEY is missing" }];
    applySpeakModelSelection("logic::luna", {
      choices,
      isBotChat: false,
      clearProviderFailure: () => { changed = true; },
      setNotice: (message) => { notice = message; },
      setLogicRoute: () => { changed = true; },
      setProviderChoice: () => { changed = true; },
      setBotProvider: () => { changed = true; },
      setGrokModel: () => { changed = true; },
      setProviderModel: () => { changed = true; },
    });
    assert.equal(changed, false);
    assert.equal(notice, "LUNA_API_KEY is missing");
  });
});
