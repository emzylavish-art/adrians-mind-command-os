import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applySpeakModelSelection,
  buildSpeakModelRouting,
  createVoiceStageTransitions,
  createBargeInTransition,
  createBargeInState,
  type SpeakModelChoice,
} from "./speak-model-routing.ts";
import type { EnvironmentModelCatalog } from "./environment-model-catalog.ts";

const freeModel = "nvidia/nemotron-3.5-lightning:free";
const nowMs = Date.now();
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
  checkedAt: new Date(nowMs - 60_000).toISOString(),
  expiresAt: new Date(nowMs + 23 * 60 * 60 * 1000).toISOString(),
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

  it("reports stale provider catalogues instead of routing from expired entries", () => {
    const staleCatalog: EnvironmentModelCatalog = {
      ...catalog,
      checkedAt: "2026-12-11T12:00:00.000Z",
      expiresAt: "2026-12-12T12:00:00.000Z",
    };
    const routing = buildSpeakModelRouting({
      logicRoutes: [],
      providerOptions: [{ id: "openrouter", label: "OpenRouter", enabled: true }],
      catalogs: [staleCatalog],
      effectiveProvider: "openrouter",
      modelTier: "Auto",
      grokModel: null,
      providerModels: { openrouter: freeModel },
      voiceStages: { inputProvider: "handy", outputProvider: "browser" },
      grokConfigured: false,
      liveProviders: { openai: false },
      customProviders: [],
      freeOnly: false,
    });
    const modelChoice = routing.modelChoices.find((choice) => choice.id === routing.selectedModel);
    assert.match(modelChoice?.reason ?? "", /stale/i);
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


describe("extracted Speak voice transitions", () => {
  it("publishes stages, times out the active stage, and reports an honest normalized sign-in failure", () => {
    const stageGenRef = { current: 0 };
    const stageTimerRef = { current: 0 };
    const overlayOpenRef = { current: true };
    const connectStateRef = { current: { stage: "idle" as const, status: "Voice mode", error: null as string | null } };
    const voiceActiveRef = { current: true };
    const speakStageOpenRef = { current: true };
    const scheduled = { callback: null as (() => void) | null };
    let canceled = 0;
    let stopped = 0;
    let listening = true;
    let overlayPhase = "idle";
    let overlayError: string | null = null;
    let error = "";
    let speakError = "";
    const transitions = createVoiceStageTransitions({
      stageGenRef, stageTimerRef, overlayOpenRef, connectStateRef, voiceActiveRef, speakStageOpenRef,
      clearStageTimeout: () => { stageGenRef.current++; stageTimerRef.current = 0; canceled++; },
      setOverlayPhase: (phase) => { overlayPhase = phase; },
      setOverlayError: (message) => { overlayError = message; },
      setError: (message) => { error = message; },
      setVoiceListening: (value) => { listening = value; },
      setSpeakCallError: (message) => { speakError = message; },
      stopVoiceSession: () => { stopped++; },
      schedule: (callback, delay) => { assert.equal(delay, 10_000); scheduled.callback = callback; return 7; },
      cancelTimer: (handle) => { assert.equal(handle, 7); canceled++; },
    });

    transitions.publishConnectStage("connecting");
    assert.equal(connectStateRef.current.stage, "connecting");
    assert.equal(overlayPhase, "connecting");
    assert.equal(stageTimerRef.current, 7);
    scheduled.callback?.();
    assert.equal(connectStateRef.current.stage, "error");
    assert.match(connectStateRef.current.error ?? "", /timed out/i);
    assert.equal(overlayPhase, "error");
    assert.match(overlayError ?? "", /timed out/i);
    assert.match(error, /timed out/i);
    assert.equal(stopped, 1);

    transitions.noteConnectFailure("connecting", "Unauthorized");
    assert.equal(voiceActiveRef.current, false);
    assert.equal(listening, false);
    assert.match(error, /Sign in is required/);
    assert.equal(speakError, error);
    assert.equal(overlayPhase, "error");
    assert.equal(canceled, 1);
  });

  it("cuts playback only on a real speak-to-interrupted transition and resumes listening after the guard window", () => {
    const bargeRef = { current: createBargeInState() };
    const holdInterruptedRef = { current: false };
    const overlayOpenRef = { current: true };
    const voiceSessionRef = { current: { isOpen: true, interruptPlayback: () => { interrupted++; } } };
    let interrupted = 0;
    let phase = "idle";
    const scheduled = { callback: null as (() => void) | null };
    const push = createBargeInTransition({
      bargeRef, holdInterruptedRef, overlayOpenRef, voiceSessionRef,
      interruptSpeakPlayback: () => { interrupted++; },
      setOverlayPhase: (next) => { phase = next; },
      schedule: (callback, delay) => { assert.equal(delay, 900); scheduled.callback = callback; return 1; },
    });
    push({ type: "session_speaking" });
    assert.equal(bargeRef.current.phase, "speaking");
    push({ type: "manual_interrupt" });
    assert.equal(bargeRef.current.phase, "interrupted");
    assert.equal(interrupted, 2);
    assert.equal(holdInterruptedRef.current, true);
    assert.equal(phase, "interrupted");
    scheduled.callback?.();
    assert.equal(bargeRef.current.phase, "listening");
    assert.equal(holdInterruptedRef.current, false);
    assert.equal(phase, "listening");
  });
});
