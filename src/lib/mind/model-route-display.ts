import type { ConsultModule } from "./model-consult.ts";

export type ProviderDisplayChoice = { id: string; label: string };
export type LogicDisplayChoice = { id: string; label: string };

export function resolveActiveModelDisplay(input: {
  mode: string;
  consultModules: readonly ConsultModule[];
  consultModel: string;
  effectiveProvider: string;
  grokModel?: string | null;
  modelTier: string;
  providerOptions: readonly ProviderDisplayChoice[];
  logicRoutes: readonly LogicDisplayChoice[];
  providerModels: Readonly<Record<string, string | undefined>>;
}) {
  const selectedOrchestratorModule = input.mode === "orchestrator"
    ? input.consultModules.find((item) => item.id === input.consultModel && item.connected)
    : undefined;
  const directControlsModelLabel = input.effectiveProvider === "grok"
    ? `Grok · ${input.grokModel ?? input.modelTier}`
    : input.providerOptions.find((option) => option.id === input.effectiveProvider)?.label
      ?? input.logicRoutes.find((option) => option.id === input.effectiveProvider)?.label
      ?? "Selected module unavailable";
  const controlsModelLabel = input.mode === "orchestrator"
    ? `Orchestrator · ${selectedOrchestratorModule?.label ?? "Choose a connected model"}`
    : directControlsModelLabel;
  const orchestratorFreeOnly = selectedOrchestratorModule?.cost === "free" || selectedOrchestratorModule?.cost === "local";
  const researchFreeOnly = input.mode === "orchestrator"
    ? Boolean(orchestratorFreeOnly)
    : input.effectiveProvider === "openrouter" || input.effectiveProvider === "nemotron" ||
      /(?:%3A|:)free$/i.test(input.effectiveProvider) || /:free$/i.test(input.providerModels[input.effectiveProvider] || "");
  return { selectedOrchestratorModule, directControlsModelLabel, controlsModelLabel, researchFreeOnly };
}
