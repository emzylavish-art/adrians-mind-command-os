import { isOpenRouterFreeModel, NEMOTRON_FREE_MODEL } from "./provider-catalog.ts";

export function providerRestriction(status: number): string | null {
  if (status === 401 || status === 403) return "credentials_rejected";
  if (status === 402) return "billing_required";
  if (status === 429) return "rate_limited";
  return null;
}

/** A bounded cooldown permits a later explicit attempt; it never schedules a paid retry. */
export function providerRetryAt(value: string | null | undefined, now = Date.now()): string {
  const seconds = Number(value);
  const parsed = value && !Number.isFinite(seconds) ? Date.parse(value) : NaN;
  const proposed = value && Number.isFinite(seconds) ? now + Math.max(0, seconds) * 1000 : Number.isFinite(parsed) ? parsed : now + 60_000;
  return new Date(Math.min(now + 24 * 60 * 60_000, Math.max(now + 1000, proposed))).toISOString();
}

/**
 * Resolve the effective default model for a provider catalogue.
 * Explicit selections are kept when still listed.
 * Dead OpenRouter `:free` selections auto-recover to NEMOTRON_FREE_MODEL (or the first live free model)
 * so every account past and future keeps a working free route without a manual click.
 * Non-free explicit selections are never silently replaced.
 */
export function preserveProviderModel(selected: string, models: string[]): { model: string; available: boolean; recovered?: boolean } {
  if (selected && models.includes(selected)) {
    return { model: selected, available: true };
  }
  if (selected && isOpenRouterFreeModel(selected)) {
    if (models.includes(NEMOTRON_FREE_MODEL)) {
      return { model: NEMOTRON_FREE_MODEL, available: true, recovered: true };
    }
    const free = models.find((id) => isOpenRouterFreeModel(id));
    if (free) return { model: free, available: true, recovered: true };
  }
  // First discovery can establish the default when nothing was selected yet.
  if (!selected) {
    const preferred = models.includes(NEMOTRON_FREE_MODEL)
      ? NEMOTRON_FREE_MODEL
      : (models.find((id) => isOpenRouterFreeModel(id)) || models[0] || "");
    return { model: preferred, available: Boolean(preferred) };
  }
  // Preserve an explicit non-free selection that left the catalogue; caller must replace it.
  return { model: selected, available: false };
}

export type ProviderCapabilities = {
  answer: "implemented";
  images: "implemented" | "unknown";
  transcription: "implemented" | "not_wired" | "unknown";
  speech: "implemented" | "not_wired" | "unknown";
  realtime: "not_wired" | "unknown";
  streaming: "implemented" | "not_wired";
};

/** Adapter evidence, not a claim of upstream availability, account access or successful inference. */
export function implementedProviderCapabilities(host: string): ProviderCapabilities {
  const audio = host === "api.x.ai" || host === "api.openai.com";
  const known = audio || host === "api.anthropic.com" || host === "generativelanguage.googleapis.com" || host === "openrouter.ai";
  return { answer: "implemented", images: known ? "implemented" : "unknown", transcription: audio ? "implemented" : known ? "not_wired" : "unknown", speech: audio ? "implemented" : known ? "not_wired" : "unknown", realtime: known ? "not_wired" : "unknown", streaming: "implemented" };
}
