import type { Sql } from "../../db.ts";
import { readSkillForgeCatalog } from "../skill-forge.server.ts";
import { listEnvironmentModelCatalogs } from "../environment-model-catalog.server.ts";
import type { EnvironmentModelCatalog } from "../environment-model-catalog.ts";
import { resolveSkillModelRoute } from "./model-routing.ts";

export type OwnerSkillModelRoute = { skillId: string; model: string; recovered: boolean; source: "preferred" | "free_fallback" };
export type OwnerSkillModelRouteResult = { ok: true; route: OwnerSkillModelRoute } | { ok: false; status: 400 | 403 | 409 | 503; error: string };

export type SkillModelRoutingDependencies = {
  readCatalog?: typeof readSkillForgeCatalog;
  listModelCatalogs?: (ownerId: string, sql: Sql) => Promise<EnvironmentModelCatalog[]>;
};

/** Resolve a model route only for an enabled, reviewed, owner-scoped skill and a fresh provider catalogue. */
export async function resolveOwnerSkillModelRoute(ownerId: string, skillId: string, sql: Sql, deps: SkillModelRoutingDependencies = {}): Promise<OwnerSkillModelRouteResult> {
  if (!ownerId.trim() || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(skillId)) return { ok: false, status: 400, error: "The Skill Forge model route identity is invalid. Nothing was sent." };
  try {
    const { catalog } = await (deps.readCatalog ?? readSkillForgeCatalog)(ownerId, sql);
    const skill = catalog.skills.find((entry) => entry.id === skillId);
    if (!skill || !skill.enabled || skill.reviewStatus !== "accepted") return { ok: false, status: 403, error: "This owner Skill Forge entry is unavailable or not approved for use. No model request was sent." };
    const catalogs = deps.listModelCatalogs ? await deps.listModelCatalogs(ownerId, sql) : await listEnvironmentModelCatalogs(ownerId, { sql });
    const modelCatalog = catalogs.find((entry) => entry.provider === "openrouter");
    if (!modelCatalog || modelCatalog.state !== "catalogued") return { ok: false, status: 503, error: "Refresh the owner's current OpenRouter model catalogue before using this skill route. No model request was sent." };
    const resolved = resolveSkillModelRoute(skill.modelRoute, modelCatalog.models);
    if (!resolved.ok) return { ok: false, status: 409, error: resolved.reason };
    return { ok: true, route: { skillId: skill.id, model: resolved.model, recovered: resolved.recovered, source: resolved.source } };
  } catch {
    return { ok: false, status: 503, error: "Owner Skill Forge or model-catalogue state could not be verified. No model request was sent." };
  }
}
