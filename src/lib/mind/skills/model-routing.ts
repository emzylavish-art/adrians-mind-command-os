import { isOpenRouterFreeModel } from "../provider-catalog.ts";
import { preserveProviderModel } from "../provider-lifecycle.ts";

export type SkillModelRoutePreference = { preferredModel: string | null; useRecoveredFreeModelFallback: boolean };
export type SkillModelRouteResolution =
  | { ok: true; provider: "openrouter"; model: string; recovered: boolean; source: "preferred" | "free_fallback" }
  | { ok: false; reason: string };

/** Resolve a skill's optional model preference only against a fresh, owner-visible catalogue.
 * Skill routes are free-only: an explicit paid/non-OpenRouter preference is blocked rather
 * than silently downgraded, and a missing free preference recovers only to a listed free model.
 */
export function resolveSkillModelRoute(preference: SkillModelRoutePreference, availableModels: readonly string[]): SkillModelRouteResolution {
  if (!preference.useRecoveredFreeModelFallback) return { ok: false, reason: "This skill's free-model recovery is disabled. No model was selected." };
  const preferred = preference.preferredModel?.trim() ?? "";
  if (preferred && !isOpenRouterFreeModel(preferred)) {
    return { ok: false, reason: "Skill model routes accept only explicit OpenRouter free models. No paid or different-provider model was selected." };
  }
  const freeModels = [...new Set(availableModels.filter(isOpenRouterFreeModel))];
  if (freeModels.length === 0) return { ok: false, reason: "No current OpenRouter free model is listed for this owner. Refresh the provider catalogue; no model request was sent." };
  const selected = preserveProviderModel(preferred, freeModels);
  if (!selected.available || !selected.model || !isOpenRouterFreeModel(selected.model)) {
    return { ok: false, reason: "The preferred model is unavailable and no listed free fallback is available. No model request was sent." };
  }
  return {
    ok: true,
    provider: "openrouter",
    model: selected.model,
    recovered: selected.recovered === true,
    source: selected.recovered ? "free_fallback" : preferred ? "preferred" : "free_fallback",
  };
}
