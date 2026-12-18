import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { dedupeSkillRecords, parseSkillCatalog, skillCategoryForText, SKILL_CATEGORIES } from "./registry.ts";
import { catalogChanges, normalizeDirectoryListing } from "./harvester.ts";
import { invokeSkillThroughBroker, type SkillBrokerDependencies } from "./broker.ts";

const seed = parseSkillCatalog(JSON.parse(readFileSync(new URL("./catalog.json", import.meta.url), "utf8")));

describe("Skill Forge catalog", () => {
  it("loads the typed seed catalog and deduplicates canonical names across directories", () => {
    assert.equal(seed.skills.length, 20);
    const duplicate = { ...seed.skills[0]!, id: "owasp-zap-copy", name: "OWASP-ZAP", sourceUrls: ["https://example.org/zap"] };
    const result = dedupeSkillRecords([seed.skills[0]!], [duplicate]);
    assert.equal(result.length, 1);
    assert.equal(result[0]?.id, "owasp-zap");
    assert.deepEqual(result[0]?.sourceUrls, [...seed.skills[0]!.sourceUrls, "https://example.org/zap"]);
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

  it("reports additions/removals/metadata changes as catalog diffs", () => {
    const next = { ...seed, version: 2, updatedAt: "2026-12-16T00:00:00.000Z", skills: seed.skills.slice(1).map((skill) => skill.id === "virustotal" ? { ...skill, health: "stale" as const, costPerCall: { ...skill.costPerCall, basis: "Pricing/free tier changed; owner review required." } } : skill) };
    assert.deepEqual(catalogChanges(seed, next), { added: [], removed: ["owasp-zap"], changed: ["virustotal"], flags: { virustotal: ["pricing_or_free_tier"] } });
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

  it("returns an honest unavailable state when the browser worker is down", async () => {
    let executed = false;
    const skill = { ...seed.skills.find((entry) => entry.id === "hyperbrowser")!, endpoint: { kind: "mcp" as const, serverId: "browser", toolName: "click" }, enabled: true, reviewStatus: "accepted" as const };
    const deps: SkillBrokerDependencies = {
      loadSkill: async () => skill, grantedScopes: async () => new Set(skill.permissionScope), isHalted: async () => false,
      hasApproval: async () => true, workerAvailable: async () => false,
      execute: async () => { executed = true; return { ok: true, text: "unexpected" }; }, emitEvent: async () => {}, taskId: "task-worker-down",
    };
    const result = await invokeSkillThroughBroker({ ownerId: "owner", skillId: skill.id, args: { action: "click" }, approvalId: "owner-approved" }, deps);
    assert.equal(result.status, "unavailable");
    assert.equal(result.ok, false);
    assert.equal(executed, false);
    assert.match(result.text, /not provisioned or reachable/i);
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
});
