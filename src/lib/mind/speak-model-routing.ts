import {
  catalogForProvider,
  environmentModelReadiness,
  type EnvironmentModelCatalog,
} from "./environment-model-catalog.ts";
import { isLogicRouteId, type LogicRouteId } from "./logic-routes.ts";

export type SpeakModelChoice = {
  id: string;
  label: string;
  enabled: boolean;
  reason?: string;
};

type ProviderChoice = {
  id: string;
  label: string;
  enabled: boolean;
  reason?: string;
};

type LogicChoice = {
  id: LogicRouteId;
  label: string;
  model: string | null;
  ready: boolean;
  reason: string;
};

export function buildSpeakModelRouting(input: {
  logicRoutes: readonly LogicChoice[];
  providerOptions: readonly ProviderChoice[];
  catalogs: readonly EnvironmentModelCatalog[];
  effectiveProvider: string;
  modelTier: string;
  grokModel: string | null;
  providerModels: Record<string, string>;
  voiceStages: { inputProvider: string; outputProvider: string };
  grokConfigured: boolean | null;
  liveProviders: Readonly<Record<string, boolean | undefined>>;
  customProviders: readonly { id: string; label: string; host: string; hasKey: boolean; status: string }[];
  freeOnly: boolean;
}): {
  modelChoices: SpeakModelChoice[];
  selectedModel: string;
  inputLabel: string;
  outputLabel: string;
} {
  const speechProviders: ProviderChoice[] = [
    { id: "xai", label: "xAI", enabled: input.grokConfigured === true && !input.freeOnly, reason: input.grokConfigured === true ? "Cloud speech is disabled by free-only mode." : "The server has not reported xAI speech as ready." },
    { id: "openai", label: "OpenAI", enabled: input.liveProviders.openai === true && !input.freeOnly, reason: input.liveProviders.openai === true ? "Cloud speech is disabled by free-only mode." : "The server has not reported OpenAI speech as ready." },
    ...input.customProviders.filter((row) => row.hasKey && (row.host === "api.x.ai" || row.host === "api.openai.com")).map((row) => ({
      id: `custom:${row.id}`, label: `${row.label} · ${row.host}`,
      enabled: !input.freeOnly && row.status !== "credentials_rejected" && row.status !== "billing_required",
      reason: input.freeOnly ? "Cloud speech is disabled by free-only mode." : row.status === "credentials_rejected" || row.status === "billing_required" ? "This provider needs connection repair before it can be selected." : "The selected provider is checked when used.",
    })),
  ];
  const modelChoices: SpeakModelChoice[] = [
    ...input.logicRoutes.map((route) => ({
      id: `logic::${route.id}`,
      label: `${route.label} · ${route.model || "configured route"}`,
      enabled: route.ready,
      reason: route.reason,
    })),
    ...input.providerOptions.flatMap((option): SpeakModelChoice[] => {
      if (option.id.startsWith("custom:")) {
        return [{ id: option.id, label: option.label, enabled: option.enabled, reason: option.reason }];
      }
      if (option.id === "nemotron") {
        return [{ id: "nemotron", label: `${option.label} · OpenRouter free route`, enabled: option.enabled, reason: option.reason }];
      }
      if (!["grok", "openai", "anthropic", "gemini", "openrouter", "ollama"].includes(option.id)) return [];
      const catalog = catalogForProvider(input.catalogs, option.id);
      const current = option.id === "grok" ? input.grokModel : input.providerModels[option.id];
      const models = [...new Set([...(catalog?.models ?? []), ...(current ? [current] : [])])];
      const rows: SpeakModelChoice[] = models.map((model) => {
        const readiness = environmentModelReadiness(catalog, model);
        return {
          id: `${option.id}::${encodeURIComponent(model)}`,
          label: `${option.label} · ${model}`,
          enabled: option.enabled && readiness.ok,
          reason: readiness.ok
            ? catalog?.capabilities[model]?.supportsTools === true
              ? "Tool-capable model listed; execution still requires a successful tool receipt."
              : "Text model listed; tool-calling capability is not confirmed."
            : readiness.error,
        };
      });
      if (option.id === "grok") rows.unshift({
        id: "grok::tier",
        label: `Grok · ${input.modelTier}`,
        enabled: option.enabled,
        reason: "Uses the existing Grok model-tier policy.",
      });
      if (rows.length) return rows;
      return current
        ? [{ id: `${option.id}::${encodeURIComponent(current)}`, label: `${option.label} · ${current}`, enabled: option.enabled, reason: option.reason }]
        : [{ id: `${option.id}::unselected`, label: option.label, enabled: option.enabled, reason: option.reason }];
    }),
  ];

  const selectedModel = isLogicRouteId(input.effectiveProvider)
    ? `logic::${input.effectiveProvider}`
    : input.effectiveProvider === "grok"
      ? input.grokModel ? `grok::${encodeURIComponent(input.grokModel)}` : "grok::tier"
      : input.effectiveProvider === "nemotron" ? "nemotron"
      : input.effectiveProvider.startsWith("custom:") ? input.effectiveProvider
      : `${input.effectiveProvider}::${input.providerModels[input.effectiveProvider] ? encodeURIComponent(input.providerModels[input.effectiveProvider]) : "unselected"}`;

  if (!modelChoices.some((option) => option.id === selectedModel)) {
    const label = input.providerOptions.find((option) => option.id === input.effectiveProvider)?.label
      ?? input.logicRoutes.find((option) => option.id === input.effectiveProvider)?.label
      ?? "Selected route";
    modelChoices.unshift({
      id: selectedModel,
      label: `${label} · current selection`,
      enabled: false,
      reason: "This saved model selection is unavailable or missing from the current catalogue. Refresh or choose another model explicitly.",
    });
  }

  const inputLabel = input.voiceStages.inputProvider === "handy"
    ? "Local Handy"
    : speechProviders.find((choice) => choice.id === input.voiceStages.inputProvider)?.label ?? input.voiceStages.inputProvider;
  const outputLabel = input.voiceStages.outputProvider === "browser"
    ? "Browser speech"
    : speechProviders.find((choice) => choice.id === input.voiceStages.outputProvider)?.label ?? input.voiceStages.outputProvider;

  return { modelChoices, selectedModel, inputLabel, outputLabel };
}

export function applySpeakModelSelection(
  id: string,
  input: {
    choices: readonly SpeakModelChoice[];
    isBotChat: boolean;
    clearProviderFailure: () => void;
    setNotice: (message: string) => void;
    setLogicRoute: (route: LogicRouteId) => void;
    setProviderChoice: (provider: string) => void;
    setBotProvider: (provider: string) => void;
    setGrokModel: (model: string | null) => void;
    setProviderModel: (provider: string, model: string) => void;
  },
): void {
  const chosen = input.choices.find((option) => option.id === id);
  if (!chosen?.enabled) {
    input.setNotice(chosen?.reason || "That model is unavailable. The current Speak model remains selected.");
    return;
  }

  if (id.startsWith("logic::")) {
    const route = id.slice("logic::".length);
    if (!isLogicRouteId(route)) {
      input.setNotice("The selected logic route is invalid. The previous model remains selected.");
      return;
    }
    input.clearProviderFailure();
    if (input.isBotChat) input.setBotProvider(route);
    else input.setLogicRoute(route);
    input.setNotice(`Speak answer route selected: ${chosen.label}. The next voice turn will use this route.`);
    return;
  }

  let providerId = id;
  let modelId = "";
  if (!id.startsWith("custom:") && id !== "nemotron") {
    const separator = id.indexOf("::");
    if (separator < 1) {
      input.setNotice("The selected model route is invalid. The previous model remains selected.");
      return;
    }
    providerId = id.slice(0, separator);
    const encodedModel = id.slice(separator + 2);
    if (encodedModel === "tier") {
      if (providerId !== "grok") return;
      modelId = "tier";
    } else if (encodedModel === "unselected") {
      input.setNotice("Choose a discovered model for this provider before using it.");
      return;
    } else {
      try { modelId = decodeURIComponent(encodedModel); }
      catch {
        input.setNotice("The selected model identifier is invalid. The previous model remains selected.");
        return;
      }
    }
  }

  input.clearProviderFailure();
  if (input.isBotChat) input.setBotProvider(id.startsWith("custom:") || id === "nemotron" ? id : providerId);
  else input.setProviderChoice(id.startsWith("custom:") || id === "nemotron" ? id : providerId);

  if (providerId === "grok") {
    if (modelId === "tier") input.setGrokModel(null);
    else input.setGrokModel(modelId);
  } else if (modelId) {
    input.setProviderModel(providerId, modelId);
  }
  input.setNotice(`Speak answer model selected: ${chosen.label}. The next voice turn will use this exact provider/model route.`);
}
