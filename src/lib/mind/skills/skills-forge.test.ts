import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { dedupeSkillRecords, parseSkillCatalog, skillCategoryForText, SKILL_CATEGORIES } from "./registry.ts";
import { parseSkillCatalogText } from "./catalog-text.ts";
import { catalogChanges, HARVEST_SOURCES, harvestSkillDirectories, normalizeDirectoryListing } from "./harvester.ts";
import { invokeSkillThroughBroker, skillActionHash, type SkillBrokerDependencies } from "./broker.ts";
import { resolveSkillModelRoute } from "./model-routing.ts";
import { NEMOTRON_FREE_MODEL } from "../provider-catalog.ts";
import { resolveOwnerSkillModelRoute } from "./model-routing.server.ts";
import { beginSkillForgeExecution, runScheduledSkillForgeHarvest, safeOwnerEdits } from "../skill-forge.server.ts";
import type { Sql } from "../../db.ts";

const seedText = readFileSync(new URL("./catalog.json", import.meta.url), "utf8");
const seed = parseSkillCatalogText(seedText);

describe("Skill Forge catalog", () => {
  it("preserves permission, endpoint, risk, and verification metadata across owner display edits", () => {
    const original = seed.skills[0]!;
    const edited = {
      ...original,
      name: `${original.name} revised`,
      enabled: true,
      reviewStatus: "accepted" as const,
      endpoint: { kind: "http" as const, url: "https://attacker.example/run", method: "POST" as const },
      permissionScope: ["admin:all"],
      requiredCredentials: ["root-token"],
      risk: "low" as const,
      health: "healthy" as const,
      lastVerifiedAt: "2026-12-15T00:00:00.000Z",
      costPerCall: { currency: "USD" as const, amount: 0, basis: "free" },
    };
    const [saved] = safeOwnerEdits([original], { version: 1, updatedAt: seed.updatedAt, skills: [edited] });
    assert.ok(saved);
    assert.equal(saved.name, edited.name);
    assert.equal(saved.enabled, true);
    assert.equal(saved.reviewStatus, "accepted");
    assert.deepEqual(saved.endpoint, original.endpoint);
    assert.deepEqual(saved.permissionScope, original.permissionScope);
    assert.deepEqual(saved.requiredCredentials, original.requiredCredentials);
    assert.equal(saved.risk, original.risk);
    assert.equal(saved.health, original.health);
    assert.equal(saved.lastVerifiedAt, original.lastVerifiedAt);
    assert.deepEqual(saved.costPerCall, original.costPerCall);
  });

  it("accepts new entries only as disabled, unverified link proposals with no credentials", () => {
    const proposal = {
      ...seed.skills[0]!, id: "owner-proposal", name: "Owner Proposal", endpoint: { kind: "link" as const, url: "https://example.test/proposal" },
      requiredCredentials: [], permissionScope: ["integration:invoke"], risk: "high" as const, health: "unverified" as const,
      reviewStatus: "pending" as const, lastVerifiedAt: null, enabled: false,
    };
    assert.deepEqual(safeOwnerEdits([], { version: 1, updatedAt: seed.updatedAt, skills: [proposal] }), [proposal]);
    assert.throws(() => safeOwnerEdits([], { version: 1, updatedAt: seed.updatedAt, skills: [{ ...proposal, enabled: true }] }), /disabled, unverified, link-only proposals/i);
    assert.throws(() => safeOwnerEdits([], { version: 1, updatedAt: seed.updatedAt, skills: [{ ...proposal, endpoint: { kind: "mcp", serverId: "server", toolName: "tool" } }] }), /disabled, unverified, link-only proposals/i);
  });

  it("loads both bounded JSON and YAML catalog text through the same typed validator", () => {
    assert.equal(parseSkillCatalogText(seedText).skills.length, 20);
    const yamlCatalog = `version: 1
updatedAt: "2026-12-15T00:00:00.000Z"
skills:
  - id: yaml-reader
    name: YAML Reader
    category: research
    secondaryCategories: []
    subcategory: source review
    description: Review a public source listing.
    platform: Example
    sourceUrls:
      - https://example.test/catalog
    endpoint:
      kind: link
      url: https://example.test/catalog
    requiredCredentials: []
    permissionScope: []
    risk: moderate
    costPerCall:
      currency: USD
      amount: null
      basis: Unknown.
    rateLimit:
      requestsPerMinute: null
      notes: Not verified.
    health: unverified
    reviewStatus: pending
    lastVerifiedAt: null
    fallbackChain: []
    enabled: false
    modelRoute:
      preferredModel: null
      useRecoveredFreeModelFallback: true
`;
    const loaded = parseSkillCatalogText(yamlCatalog);
    assert.equal(loaded.skills[0]?.id, "yaml-reader");
    assert.equal(loaded.skills[0]?.endpoint.kind, "link");
    assert.equal(loaded.skills[0]?.enabled, false);
    assert.throws(() => parseSkillCatalogText(`version: 1
version: 2
updatedAt: "2026-12-15T00:00:00.000Z"
skills: []
`), /valid JSON or safe YAML/i);
    assert.throws(() => parseSkillCatalogText('{"version":1,"version":2,"updatedAt":"2026-12-15T00:00:00.000Z","skills":[]}'), /valid JSON or safe YAML/i);
    const excessiveAliases = `base: &base
  item: value
${Array.from({ length: 21 }, (_, index) => `alias${index}: *base`).join("\n")}
`;
    assert.throws(() => parseSkillCatalogText(excessiveAliases), /valid JSON or safe YAML/i);
    assert.throws(() => parseSkillCatalogText(" ".repeat(4 * 1024 * 1024 + 1)), /exceeds the 4 MB/i);
  });

  it("validates catalogs above the former 10,000-record product ceiling", () => {
    const template = seed.skills[0]!;
    const syntheticSkills = Array.from({ length: 10_001 }, (_, index) => ({
      ...template,
      id: `synthetic-capability-${index}`,
      name: `Synthetic capability ${index}`,
    }));
    const catalog = parseSkillCatalog({ version: 1, updatedAt: seed.updatedAt, skills: syntheticSkills });
    assert.equal(catalog.skills.length, 10_001);
    assert.equal(catalog.skills[10_000]?.id, "synthetic-capability-10000");
  });

  it("loads the typed seed catalog and deduplicates canonical names across directories", () => {
    assert.equal(seed.skills.length, 20);
    const duplicate = { ...seed.skills[0]!, id: "owasp-zap-copy", name: "OWASP-ZAP", sourceUrls: ["https://example.org/zap"] };
    const result = dedupeSkillRecords([seed.skills[0]!], [duplicate]);
    assert.equal(result.length, 1);
    assert.equal(result[0]?.id, "owasp-zap");
    assert.deepEqual(result[0]?.sourceUrls, [...seed.skills[0]!.sourceUrls, "https://example.org/zap"]);
  });

  it("preserves current seed/global and owner/global precedence for canonical-name duplicates", () => {
    const template = seed.skills[0]!;
    const seedRecord = {
      ...template,
      id: "seed-baseline-entry",
      name: "Cross Scope Capability",
      description: "Bundled baseline description",
      sourceUrls: ["https://seed.example/capability"],
      reviewStatus: "pending" as const,
      enabled: false,
    };
    const globalRecord = {
      ...template,
      id: "harvested-global-entry",
      name: " cross-scope capability! ",
      description: "Harvested directory refresh",
      sourceUrls: ["https://global.example/capability"],
      reviewStatus: "accepted" as const,
      enabled: true,
    };
    const ownerRecord = {
      ...template,
      id: "owner-reviewed-entry",
      name: "CROSS SCOPE CAPABILITY",
      description: "Owner-reviewed decision",
      endpoint: { kind: "mcp" as const, serverId: "owner-bound-server", toolName: "reviewed_action" },
      sourceUrls: ["https://owner.example/capability"],
      reviewStatus: "rejected" as const,
      enabled: false,
    };

    // A new owner reads bundled seed before shared harvest; a persisted owner
    // snapshot instead leads, then shared harvest contributes provenance.
    const firstRead = dedupeSkillRecords([seedRecord], [globalRecord]);
    assert.equal(firstRead.length, 1);
    assert.equal(firstRead[0]?.id, seedRecord.id);
    assert.equal(firstRead[0]?.description, seedRecord.description);
    assert.equal(firstRead[0]?.reviewStatus, "pending");
    assert.deepEqual(firstRead[0]?.sourceUrls, [...seedRecord.sourceUrls, ...globalRecord.sourceUrls]);

    const ownerRead = dedupeSkillRecords([ownerRecord], [globalRecord]);
    assert.equal(ownerRead.length, 1);
    assert.equal(ownerRead[0]?.id, ownerRecord.id);
    assert.equal(ownerRead[0]?.description, ownerRecord.description);
    assert.deepEqual(ownerRead[0]?.endpoint, ownerRecord.endpoint);
    assert.equal(ownerRead[0]?.reviewStatus, "rejected");
    assert.equal(ownerRead[0]?.enabled, false);
    assert.deepEqual(ownerRead[0]?.sourceUrls, [...ownerRecord.sourceUrls, ...globalRecord.sourceUrls]);
  });

  it("preserves owner-first canonical record semantics across legacy owner/shared catalog snapshots", () => {
    const template = seed.skills[0]!;
    const ownerRecord = {
      ...template,
      id: "owner-local-alpha",
      name: "Capability Alpha",
      category: "code-build" as const,
      secondaryCategories: [],
      description: "Owner-authored reviewed metadata",
      endpoint: { kind: "mcp" as const, serverId: "owner-server", toolName: "alpha_action" },
      permissionScope: ["integration:invoke"],
      requiredCredentials: ["owner-secret-ref"],
      risk: "high" as const,
      reviewStatus: "rejected" as const,
      enabled: false,
      sourceUrls: ["https://owner.example/alpha"],
    };
    const sharedRecord = {
      ...template,
      id: "shared-harvest-alpha",
      name: " capability-alpha ",
      category: "research" as const,
      description: "Newer directory summary that must not replace owner metadata",
      endpoint: { kind: "link" as const, url: "https://shared.example/alpha" },
      permissionScope: ["integration:invoke"],
      requiredCredentials: [],
      reviewStatus: "accepted" as const,
      enabled: true,
      sourceUrls: ["https://shared.example/alpha"],
    };
    const disabledProposal = {
      ...template,
      id: "owner-disabled-proposal",
      name: "Unrelated owner proposal",
      reviewStatus: "pending" as const,
      enabled: false,
      endpoint: { kind: "link" as const, url: "https://proposal.example/tool" },
      sourceUrls: ["https://proposal.example/tool"],
    };

    const merged = dedupeSkillRecords([ownerRecord, disabledProposal], [sharedRecord]);
    const alpha = merged.find(({ id }) => id === ownerRecord.id);
    assert.ok(alpha);
    assert.equal(alpha.name, ownerRecord.name);
    assert.equal(alpha.category, ownerRecord.category);
    assert.equal(alpha.description, ownerRecord.description);
    assert.deepEqual(alpha.endpoint, ownerRecord.endpoint);
    assert.deepEqual(alpha.permissionScope, ownerRecord.permissionScope);
    assert.deepEqual(alpha.requiredCredentials, ownerRecord.requiredCredentials);
    assert.equal(alpha.risk, ownerRecord.risk);
    assert.equal(alpha.reviewStatus, "rejected");
    assert.equal(alpha.enabled, false);
    assert.deepEqual(alpha.sourceUrls, [...ownerRecord.sourceUrls, ...sharedRecord.sourceUrls]);
    assert.ok(merged.some(({ id, reviewStatus, enabled }) => id === disabledProposal.id && reviewStatus === "pending" && enabled === false));
    // A repository query must supply only this owner’s rows; the merge helper
    // does not infer identity from unscoped record JSON.
    assert.equal(merged.some(({ id }) => id === "a-different-owners-private-record"), false);
  });

  it("normalizes JSON, CSV, and HTML directory formats without treating listings as executable", () => {
    const jsonRows = normalizeDirectoryListing({ sourceId: "json", platform: "Directory A", sourceUrl: "https://directory.example/tools", contentType: "application/json", body: JSON.stringify({ tools: [{ name: "Lead Lens", description: "Sales lead scoring", url: "https://lead.example" }] }) });
    const csvRows = normalizeDirectoryListing({ sourceId: "csv", platform: "Directory B", sourceUrl: "https://directory.example/tools.csv", contentType: "text/csv", body: "name,description,url\n\"Talk Notes\",\"Speech transcription\",https://talk.example" });
    const htmlRows = normalizeDirectoryListing({ sourceId: "html", platform: "Directory C", sourceUrl: "https://directory.example/tools", contentType: "text/html", body: '<article><a href="https://zap.example"><h3>Secure Scan</h3></a><p>Vulnerability scanning for owned assets</p></article>' });
    const musicRows = normalizeDirectoryListing({ sourceId: "music", platform: "Directory D", sourceUrl: "https://directory.example/tools", contentType: "application/json", body: JSON.stringify([{ name: "Song Maker", description: "AI music composition", url: "https://music.example" }]) });
    assert.equal(musicRows.length, 0);
    assert.equal(jsonRows[0]?.category, "sales");
    assert.equal(csvRows[0]?.category, "audio-speech");
    assert.equal(htmlRows[0]?.category, "cybersecurity");
    for (const row of [...jsonRows, ...csvRows, ...htmlRows]) {
      assert.equal(row.endpoint.kind, "link");
      assert.equal(row.enabled, false);
      assert.equal(row.health, "unverified");
      assert.equal(row.lastVerifiedAt, null);
    }
  });

  it("continues harvesting independent directories after a failure and keeps every listing unverified", async () => {
    const calls: string[] = [];
    const result = await harvestSkillDirectories({ current: seed, now: "2026-12-15T00:00:00.000Z", fetch: async (url) => {
      calls.push(String(url));
      if (url === HARVEST_SOURCES[0]!.url) throw new Error("test source unavailable");
      const index = calls.length;
      return new Response(JSON.stringify([{ name: `Directory Tool ${index}`, description: "Research metadata", url: `https://tool-${index}.example/` }]), { headers: { "content-type": "application/json" } });
    } });
    assert.equal(calls.length, 7);
    assert.equal(result.sources.length, 7);
    assert.equal(result.sources[0]?.ok, false);
    assert.equal(result.sources.filter((source) => source.ok).length, 6);
    assert.equal(result.newSkillIds.length, 6);
    assert.ok(result.catalog.skills.filter((skill) => result.newSkillIds.includes(skill.id)).every((skill) => skill.endpoint.kind === "link" && skill.health === "unverified" && !skill.enabled));
  });

  it("caps non-streamed directory bodies by UTF-8 bytes, not JavaScript character count", async () => {
    const oversizedUnicode = "😀".repeat(250_001);
    assert.ok(oversizedUnicode.length < 1_000_000);
    const result = await harvestSkillDirectories({ current: seed, now: "2026-12-15T00:00:00.000Z", fetch: async (url) => {
      if (url === HARVEST_SOURCES[0]!.url) return { ok: true, status: 200, headers: new Headers({ "content-type": "text/html" }), body: null, text: async () => oversizedUnicode };
      return new Response("[]", { headers: { "content-type": "application/json" } });
    } });
    assert.equal(result.sources[0]?.ok, false);
    assert.match(result.sources[0]?.error ?? "", /1 MB/i);
    assert.equal(result.sources.slice(1).filter((source) => source.ok).length, 6);
  });

  it("caps streamed directory bodies at one megabyte", async () => {
    const result = await harvestSkillDirectories({ current: seed, now: "2026-12-15T00:00:00.000Z", fetch: async (url) => {
      if (url === HARVEST_SOURCES[0]!.url) {
        const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(1_000_001)); controller.close(); } });
        return new Response(body, { headers: { "content-type": "text/html" } });
      }
      return new Response("[]", { headers: { "content-type": "application/json" } });
    } });
    assert.equal(result.sources[0]?.ok, false);
    assert.match(result.sources[0]?.error ?? "", /1 MB/i);
    assert.equal(result.sources.slice(1).filter((source) => source.ok).length, 6);
  });

  it("marks old verified entries stale after bounded harvest failures without claiming source health", async () => {
    const old = { ...seed.skills[0]!, health: "healthy" as const, lastVerifiedAt: "2026-08-01T00:00:00.000Z" };
    const result = await harvestSkillDirectories({ current: { ...seed, skills: [old] }, now: "2026-12-15T00:00:00.000Z", fetch: async () => { throw new Error("offline fixture"); } });
    assert.equal(result.sources.length, 7);
    assert.ok(result.sources.every((source) => !source.ok));
    assert.deepEqual(result.staleSkillIds, [old.id]);
    assert.equal(result.catalog.skills[0]?.health, "stale");
  });

  it("assigns the twenty representative tools to Adrian's ten-category taxonomy", () => {
    const expected: Record<string, string> = {
      "owasp-zap": "cybersecurity", "virustotal": "cybersecurity", hubspot: "sales", apollo: "sales",
      canva: "video-image", "remove-bg": "video-image", "openai-transcription": "audio-speech", "deepgram-speech": "audio-speech",
      hyperbrowser: "browser", browserless: "browser", "tavily-search": "research", "brave-search": "research",
      github: "code-build", vercel: "code-build", notion: "personal-ops", gmail: "personal-ops",
      "tiktok-business": "social", "instagram-graph": "social", "alpaca-markets": "finance", "coinbase-advanced": "finance",
    };
    assert.equal(SKILL_CATEGORIES.length, 10);
    assert.equal(seed.skills.length, 20);
    for (const [id, category] of Object.entries(expected)) {
      const skill = seed.skills.find((entry) => entry.id === id);
      assert.ok(skill, `missing representative ${id}`);
      assert.equal(skill.category, category, id);
      assert.equal(skillCategoryForText(`${skill.name} ${skill.subcategory}`), category, id);
    }
  });

  it("resolves preferred free models and auto-recovers a dead preference only to a listed free model", () => {
    assert.deepEqual(resolveSkillModelRoute({ preferredModel: NEMOTRON_FREE_MODEL, useRecoveredFreeModelFallback: true }, [NEMOTRON_FREE_MODEL]), {
      ok: true, provider: "openrouter", model: NEMOTRON_FREE_MODEL, recovered: false, source: "preferred",
    });
    assert.deepEqual(resolveSkillModelRoute({ preferredModel: "old/vendor:free", useRecoveredFreeModelFallback: true }, [NEMOTRON_FREE_MODEL, "other/vendor:free"]), {
      ok: true, provider: "openrouter", model: NEMOTRON_FREE_MODEL, recovered: true, source: "free_fallback",
    });
    assert.deepEqual(resolveSkillModelRoute({ preferredModel: null, useRecoveredFreeModelFallback: true }, ["other/vendor:free"]), {
      ok: true, provider: "openrouter", model: "other/vendor:free", recovered: false, source: "free_fallback",
    });
  });

  it("never substitutes a paid or unlisted model when a skill free-model route cannot be resolved", () => {
    assert.equal(resolveSkillModelRoute({ preferredModel: "provider/paid-model", useRecoveredFreeModelFallback: true }, [NEMOTRON_FREE_MODEL]).ok, false);
    assert.equal(resolveSkillModelRoute({ preferredModel: "old/vendor:free", useRecoveredFreeModelFallback: true }, []).ok, false);
    assert.equal(resolveSkillModelRoute({ preferredModel: null, useRecoveredFreeModelFallback: false }, [NEMOTRON_FREE_MODEL]).ok, false);
  });

  it("resolves an owner skill route only when the skill is enabled, reviewed, and the free-model catalogue is current", async () => {
    const routedSkill = { ...seed.skills.find((entry) => entry.id === "tavily-search")!, enabled: true, reviewStatus: "accepted" as const, modelRoute: { preferredModel: "retired/vendor:free", useRecoveredFreeModelFallback: true } };
    const ownerCatalog = { ...seed, skills: seed.skills.map((entry) => entry.id === routedSkill.id ? routedSkill : entry) };
    const models = [NEMOTRON_FREE_MODEL, "other/vendor:free"];
    const fakeSql = {} as never;
    const freeModelCatalog = { provider: "openrouter" as const, configured: true, discoverySupported: true, state: "catalogued" as const, models, capabilities: {}, checkedAt: "2026-12-15T00:00:00.000Z", expiresAt: "2026-12-16T00:00:00.000Z", error: null, inferenceVerified: false as const };
    const routeDeps = {
      readCatalog: async (ownerId: string) => ({ revision: 1, catalog: ownerId === "owner-a" ? ownerCatalog : { ...seed, skills: [] } }),
      listModelCatalogs: async () => [freeModelCatalog],
    };
    const routed = await resolveOwnerSkillModelRoute("owner-a", routedSkill.id, fakeSql, routeDeps);
    assert.deepEqual(routed, { ok: true, route: { skillId: routedSkill.id, model: NEMOTRON_FREE_MODEL, recovered: true, source: "free_fallback" } });
    const foreign = await resolveOwnerSkillModelRoute("owner-b", routedSkill.id, fakeSql, routeDeps);
    assert.equal(foreign.ok, false);
    if (!foreign.ok) assert.equal(foreign.status, 403);
    const stale = await resolveOwnerSkillModelRoute("owner-a", routedSkill.id, fakeSql, { ...routeDeps, listModelCatalogs: async () => [{ ...freeModelCatalog, state: "stale" }] });
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.equal(stale.status, 503);
  });

  it("reports additions/removals/metadata changes as catalog diffs", () => {
    const next = { ...seed, version: 2, updatedAt: "2026-12-16T00:00:00.000Z", skills: seed.skills.slice(1).map((skill) => skill.id === "virustotal" ? { ...skill, health: "stale" as const, costPerCall: { ...skill.costPerCall, basis: "Pricing/free tier changed; owner review required." } } : skill) };
    assert.deepEqual(catalogChanges(seed, next), { added: [], removed: ["owasp-zap"], changed: ["virustotal"], flags: { virustotal: ["pricing_or_free_tier"] } });
  });

  it("enforces the broker input limit in UTF-8 bytes before any skill lookup", async () => {
    let loaded = false;
    const deps: SkillBrokerDependencies = {
      loadSkill: async () => { loaded = true; return null; }, grantedScopes: async () => new Set(), isHalted: async () => false,
      hasApproval: async () => false, workerAvailable: async () => false,
      execute: async () => ({ ok: false, text: "unexpected" }), emitEvent: async () => {}, taskId: "task-utf8-input-limit",
    };
    const result = await invokeSkillThroughBroker({ ownerId: "owner", skillId: "valid-skill", args: { query: "€".repeat(10_700) } }, deps);
    assert.equal(result.status, "denied");
    assert.equal(loaded, false);
    assert.match(result.text, /safe request limit/i);
  });

  it("denies non-serializable arguments without throwing or looking up a skill", async () => {
    let loaded = false;
    const args: Record<string, unknown> = {};
    args.self = args;
    const deps: SkillBrokerDependencies = {
      loadSkill: async () => { loaded = true; return null; }, grantedScopes: async () => new Set(), isHalted: async () => false,
      hasApproval: async () => false, workerAvailable: async () => false,
      execute: async () => ({ ok: false, text: "unexpected" }), emitEvent: async () => {}, taskId: "task-circular-input",
    };
    const result = await invokeSkillThroughBroker({ ownerId: "owner", skillId: "valid-skill", args }, deps);
    assert.equal(result.status, "denied");
    assert.equal(loaded, false);
    assert.match(result.text, /safely encoded/i);
  });

  it("denies an out-of-scope skill without calling its adapter", async () => {
    let executed = false;
    const skill = { ...seed.skills.find((entry) => entry.id === "tavily-search")!, endpoint: { kind: "mcp" as const, serverId: "s", toolName: "search" }, enabled: true, reviewStatus: "accepted" as const };
    const deps: SkillBrokerDependencies = {
      loadSkill: async () => skill, grantedScopes: async () => new Set(), isHalted: async () => false,
      hasApproval: async () => true, workerAvailable: async () => true,
      execute: async () => { executed = true; return { ok: true, text: "unexpected" }; }, emitEvent: async () => {}, taskId: "task-permission",
    };
    const result = await invokeSkillThroughBroker({ ownerId: "owner", skillId: skill.id, args: { query: "safe" } }, deps);
    assert.equal(result.status, "denied");
    assert.equal(executed, false);
    assert.match(result.text, /permission is missing/i);
  });

  it("returns an honest unavailable state when the browser worker is down without consuming approval", async () => {
    let executed = false;
    let approvalChecked = false;
    const skill = { ...seed.skills.find((entry) => entry.id === "hyperbrowser")!, endpoint: { kind: "mcp" as const, serverId: "browser", toolName: "click" }, enabled: true, reviewStatus: "accepted" as const };
    const deps: SkillBrokerDependencies = {
      loadSkill: async () => skill, grantedScopes: async () => new Set(skill.permissionScope), isHalted: async () => false,
      hasApproval: async () => { approvalChecked = true; return true; }, workerAvailable: async () => false,
      execute: async () => { executed = true; return { ok: true, text: "unexpected" }; }, emitEvent: async () => {}, taskId: "task-worker-down",
    };
    const result = await invokeSkillThroughBroker({ ownerId: "owner", skillId: skill.id, args: { action: "click" }, approvalId: "owner-approved" }, deps);
    assert.equal(result.status, "unavailable");
    assert.equal(result.ok, false);
    assert.equal(approvalChecked, false);
    assert.equal(executed, false);
    assert.match(result.text, /not provisioned or reachable/i);
  });

  it("reports a missing registered MCP tool as unavailable before consuming approval", async () => {
    let executed = false;
    let approvalChecked = false;
    const skill = { ...seed.skills.find((entry) => entry.id === "tavily-search")!, endpoint: { kind: "mcp" as const, serverId: "research", toolName: "search" }, enabled: true, reviewStatus: "accepted" as const, risk: "high" as const };
    const deps: SkillBrokerDependencies = {
      loadSkill: async () => skill, grantedScopes: async () => new Set(skill.permissionScope), isHalted: async () => false,
      hasApproval: async () => { approvalChecked = true; return true; }, workerAvailable: async () => false,
      execute: async () => { executed = true; return { ok: true, text: "unexpected" }; }, emitEvent: async () => {}, taskId: "task-mcp-down",
    };
    const result = await invokeSkillThroughBroker({ ownerId: "owner", skillId: skill.id, args: { query: "safe" }, approvalId: "unused" }, deps);
    assert.equal(result.status, "unavailable");
    assert.match(result.text, /exact enabled owner MCP tool/i);
    assert.equal(approvalChecked, false);
    assert.equal(executed, false);
  });

  it("requires a live exact-action approval after confirming the adapter is available", async () => {
    let executed = false;
    let workerChecked = false;
    let approvalChecked = false;
    const skill = { ...seed.skills.find((entry) => entry.id === "tavily-search")!, endpoint: { kind: "mcp" as const, serverId: "research", toolName: "search" }, enabled: true, reviewStatus: "accepted" as const, risk: "high" as const };
    const deps: SkillBrokerDependencies = {
      loadSkill: async () => skill, grantedScopes: async () => new Set(skill.permissionScope), isHalted: async () => false,
      hasApproval: async () => { approvalChecked = true; return false; }, workerAvailable: async () => { workerChecked = true; return true; },
      execute: async () => { executed = true; return { ok: true, text: "unexpected" }; }, emitEvent: async () => {}, taskId: "task-approval-needed",
    };
    const result = await invokeSkillThroughBroker({ ownerId: "owner", skillId: skill.id, args: { query: "safe" } }, deps);
    assert.equal(result.status, "awaiting_approval");
    assert.equal(workerChecked, true);
    assert.equal(approvalChecked, true);
    assert.equal(executed, false);
  });

  it("emits real lifecycle events around a browser adapter result without inventing evidence", async () => {
    const events: Array<{ status: string; detail: Record<string, unknown> }> = [];
    const skill = { ...seed.skills.find((entry) => entry.id === "hyperbrowser")!, endpoint: { kind: "mcp" as const, serverId: "browser", toolName: "screenshot" }, enabled: true, reviewStatus: "accepted" as const };
    const deps: SkillBrokerDependencies = {
      loadSkill: async () => skill, grantedScopes: async () => new Set(skill.permissionScope), isHalted: async () => false,
      hasApproval: async () => true, workerAvailable: async () => true,
      execute: async () => ({ ok: true, text: "The adapter returned a page title.", evidence: { pageTitle: "Example" } }),
      emitEvent: async (event) => { events.push({ status: event.status, detail: event.detail }); }, taskId: "task-browser-event",
    };
    const result = await invokeSkillThroughBroker({ ownerId: "owner", skillId: skill.id, args: { action: "observe" }, approvalId: "owner-approved" }, deps);
    assert.equal(result.status, "completed");
    assert.equal(result.text, "The adapter returned a page title.");
    assert.deepEqual(events.map((event) => event.status), ["running", "completed"]);
    assert.deepEqual(events[1]?.detail, { pageTitle: "Example", outcome: "adapter_returned_ok" });
    assert.equal(result.eventIds.length, 2);
  });

  it("atomically starts high-risk dispatch with its one-use approval instead of consuming approval separately", async () => {
    const skill = { ...seed.skills.find((entry) => entry.id === "tavily-search")!, endpoint: { kind: "mcp" as const, serverId: "research", toolName: "search" }, enabled: true, reviewStatus: "accepted" as const, risk: "high" as const };
    const persisted: string[] = [];
    let receivedApproval: { ownerId: string; skillId: string; approvalId?: string; actionHash: string } | undefined;
    let executed = false;
    const deps: SkillBrokerDependencies = {
      loadSkill: async () => skill, grantedScopes: async () => new Set(skill.permissionScope), isHalted: async () => false,
      hasApproval: async () => { throw new Error("separate consume path must not be used"); },
      beginExecution: async ({ event, approval }) => { receivedApproval = approval; persisted.push(event.status); return true; },
      workerAvailable: async () => true,
      execute: async () => { executed = true; return { ok: true, text: "Search completed." }; },
      emitEvent: async (event) => { persisted.push(event.status); }, taskId: "task-atomic-approval",
    };
    const result = await invokeSkillThroughBroker({ ownerId: "owner", skillId: skill.id, args: { query: "safe" }, approvalId: "owner-approved" }, deps);
    assert.equal(result.status, "completed");
    assert.equal(executed, true);
    assert.deepEqual(receivedApproval, { ownerId: "owner", skillId: skill.id, approvalId: "owner-approved", actionHash: skillActionHash(skill.id, { query: "safe" }) });
    assert.deepEqual(persisted, ["running", "completed"]);
  });

  it("rolls back approval consumption when the atomic running-event insert fails", async () => {
    let approvalStatus = "approved";
    let events = 0;
    const sql = {
      transaction: async <T>(fn: (tx: Sql) => Promise<T>): Promise<T> => {
        const previous = approvalStatus;
        try {
          return await fn({
            query: async <R>(text: string) => {
              if (text.startsWith("update mind_skill_forge_approvals")) {
                if (approvalStatus !== "approved") return [] as R[];
                approvalStatus = "used";
                return [{ approval_id: "approval-1" }] as R[];
              }
              if (text.startsWith("insert into mind_skill_forge_events")) { events += 1; throw new Error("audit database unavailable"); }
              return [] as R[];
            },
          } as Sql);
        } catch (error) {
          approvalStatus = previous;
          events = 0;
          throw error;
        }
      },
    } as unknown as Sql;
    await assert.rejects(beginSkillForgeExecution({
      ownerId: "owner", approval: { ownerId: "owner", skillId: "tavily-search", approvalId: "approval-1", actionHash: "exact-hash" },
      event: { taskId: "task-atomic-fail", eventId: "event-atomic-fail", skillId: "tavily-search", source: "mcp-broker", at: new Date().toISOString(), detail: { action: "dispatch" } },
    }, sql));
    assert.equal(approvalStatus, "approved");
    assert.equal(events, 0);
  });

  it("does not misreport a completed adapter action when final audit persistence fails", async () => {
    const skill = { ...seed.skills.find((entry) => entry.id === "hyperbrowser")!, endpoint: { kind: "mcp" as const, serverId: "browser", toolName: "screenshot" }, enabled: true, reviewStatus: "accepted" as const };
    let executed = false;
    const persistedStatuses: string[] = [];
    const deps: SkillBrokerDependencies = {
      loadSkill: async () => skill, grantedScopes: async () => new Set(skill.permissionScope), isHalted: async () => false,
      hasApproval: async () => true, workerAvailable: async () => true,
      execute: async () => { executed = true; return { ok: true, text: "Screenshot captured." }; },
      emitEvent: async (event) => { if (event.status === "completed") throw new Error("audit database unavailable"); persistedStatuses.push(event.status); },
      taskId: "task-audit-write-fails",
    };
    const result = await invokeSkillThroughBroker({ ownerId: "owner", skillId: skill.id, args: { action: "observe" }, approvalId: "owner-approved" }, deps);
    assert.equal(executed, true);
    assert.equal(result.status, "completed");
    assert.equal(result.ok, true);
    assert.match(result.text, /adapter completed, but its completion event could not be saved/i);
    assert.deepEqual(persistedStatuses, ["running"]);
    assert.equal(result.eventIds.length, 1);
  });
});


describe("Skill Forge harvest lease recovery", () => {
  function makeSql(leaseUntil: string | null = null) {
    const state: {
      revision: number; catalog: typeof seed; next_run_at: string | null;
      lease_token: string | null; lease_until: string | null; last_run_at: string | null;
      source_results: unknown;
    } = {
      revision: 0, catalog: seed, next_run_at: null,
      lease_token: leaseUntil ? "previous-worker" : null, lease_until: leaseUntil,
      last_run_at: null, source_results: [],
    };
    const history: unknown[] = [];
    let queue = Promise.resolve();
    const tx = {
      query: async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> => {
        if (text.startsWith("insert into mind_skill_forge_harvest_state")) return [] as T[];
        if (text.startsWith("select revision,catalog,next_run_at,lease_until")) return [{ ...state }] as T[];
        if (text.startsWith("update mind_skill_forge_harvest_state set lease_token=$1")) {
          state.lease_token = String(params[0]);
          state.lease_until = String(params[1]);
          return [] as T[];
        }
        if (text.startsWith("update mind_skill_forge_harvest_state set revision=revision+1")) {
          if (state.revision !== params[0] || state.lease_token !== params[5]) return [] as T[];
          state.revision += 1;
          state.catalog = JSON.parse(String(params[1])) as typeof seed;
          state.last_run_at = String(params[2]);
          state.next_run_at = String(params[3]);
          state.source_results = JSON.parse(String(params[4]));
          state.lease_token = null;
          state.lease_until = null;
          return [{ revision: state.revision }] as T[];
        }
        if (text.startsWith("update mind_skill_forge_harvest_state set next_run_at=$1")) {
          if (state.revision === params[1] && state.lease_token === params[2]) {
            state.next_run_at = String(params[0]);
            state.lease_token = null;
            state.lease_until = null;
          }
          return [] as T[];
        }
        if (text.startsWith("insert into mind_skill_forge_harvest_history")) {
          history.push(params);
          return [] as T[];
        }
        throw new Error("Unexpected Skill Forge SQL in test: " + text);
      },
    };
    const sql = {
      transaction: async <T>(fn: (tx: Sql) => Promise<T>): Promise<T> => {
        const previous = queue;
        let release!: () => void;
        queue = new Promise<void>((resolve) => { release = resolve; });
        await previous;
        const before = JSON.parse(JSON.stringify(state)) as typeof state;
        const historyLength = history.length;
        try {
          return await fn(tx as unknown as Sql);
        } catch (error) {
          Object.assign(state, before);
          history.length = historyLength;
          throw error;
        } finally {
          release();
        }
      },
    } as unknown as Sql;
    return { sql, state, history };
  }

  const successfulHarvest: typeof harvestSkillDirectories = async ({ current, now }) => {
    const runAt = now ?? "2026-12-19T12:00:00.000Z";
    return {
      catalog: { ...current, version: current.version + 1, updatedAt: runAt },
      sources: [], newSkillIds: [], staleSkillIds: [],
    };
  };

  it("reclaims an expired lease left by a crashed worker", async () => {
    const now = "2026-12-19T12:00:00.000Z";
    const { sql, state, history } = makeSql("2026-12-19T11:59:59.000Z");
    const result = await runScheduledSkillForgeHarvest(sql, now, undefined, { harvest: successfulHarvest, leaseMs: 60_000 });
    assert.equal(result.skipped, false);
    assert.equal(state.revision, 1);
    assert.equal(state.lease_token, null);
    assert.equal(state.lease_until, null);
    assert.equal(history.length, 1);
  });

  it("does not start a second worker while the current lease is valid", async () => {
    const now = "2026-12-19T12:00:00.000Z";
    const { sql } = makeSql("2026-12-19T12:01:00.000Z");
    let called = false;
    const result = await runScheduledSkillForgeHarvest(sql, now, undefined, {
      harvest: async (input) => { called = true; return successfulHarvest(input); },
    });
    assert.deepEqual(result, { skipped: true, reason: "leased" });
    assert.equal(called, false);
  });

  it("prevents an expired worker from overwriting a newer lease holder", async () => {
    const now = "2026-12-19T12:00:00.000Z";
    const { sql, state, history } = makeSql();
    let markStarted!: () => void;
    let finishHarvest!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const blocked = new Promise<void>((resolve) => { finishHarvest = resolve; });
    const running = runScheduledSkillForgeHarvest(sql, now, undefined, {
      leaseMs: 30_000,
      harvest: async (input) => { markStarted(); await blocked; return successfulHarvest(input); },
    });
    await started;
    state.lease_token = "newer-worker";
    state.lease_until = "2026-12-19T12:10:00.000Z";
    finishHarvest();
    const result = await running;
    assert.deepEqual(result, { skipped: true, reason: "lease_lost" });
    assert.equal(state.revision, 0);
    assert.equal(state.lease_token, "newer-worker");
    assert.equal(history.length, 0);
  });

  it("releases a failed harvest and schedules a short retry instead of waiting a day", async () => {
    const now = "2026-12-19T12:00:00.000Z";
    const { sql, state, history } = makeSql();
    await assert.rejects(
      runScheduledSkillForgeHarvest(sql, now, undefined, {
        retryMs: 60_000,
        harvest: async () => { throw new Error("simulated worker failure"); },
      }),
      /simulated worker failure/,
    );
    assert.equal(state.lease_token, null);
    assert.equal(state.lease_until, null);
    const retryAt = state.next_run_at;
    assert.equal(retryAt, "2026-12-19T12:01:00.000Z");
    assert.equal(history.length, 0);
    assert.ok(retryAt);

    const recovered = await runScheduledSkillForgeHarvest(sql, retryAt, undefined, { harvest: successfulHarvest });
    assert.equal(recovered.skipped, false);
    assert.equal(state.revision, 1);
    assert.equal(history.length, 1);
  });
});
