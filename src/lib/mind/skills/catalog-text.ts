import { parse as parseYaml } from "yaml";
import { parseSkillCatalog, type SkillCatalog } from "./registry.ts";

const MAX_CATALOG_BYTES = 4_000_000;

/** Load bounded JSON or safe YAML catalog text, then apply the exact same schema validation. */
export function parseSkillCatalogText(source: string): SkillCatalog {
  if (typeof source !== "string" || source.length > MAX_CATALOG_BYTES || new TextEncoder().encode(source).byteLength > MAX_CATALOG_BYTES) {
    throw new Error("Skill Forge catalog text exceeds the 4 MB limit.");
  }

  let value: unknown;
  try {
    // YAML 1.2 includes JSON syntax. Using one parser means duplicate mapping
    // keys are rejected consistently in both formats instead of JSON.parse's
    // silent last-key-wins behavior.
    value = parseYaml(source, { schema: "core", uniqueKeys: true, maxAliasCount: 20 });
  } catch {
    throw new Error("Skill Forge catalog must be valid JSON or safe YAML.");
  }
  return parseSkillCatalog(value);
}
