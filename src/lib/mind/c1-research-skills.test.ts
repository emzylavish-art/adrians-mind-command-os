import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fairResearchCitations, performDeepResearch, type ResearchSource } from "./research.ts";
import { inspectResearchSource, enrichResearchResult, buildEvidenceReport } from "./research-evidence.server.ts";
import { searchWithGrok } from "./xai-search.ts";
import { researchConfigFingerprint, assertResearchRetry } from "./research-service.server.ts";
import { researchFollowupContext, mergeResearchEvidence } from "./research-followup.ts";
import { mergeSourceObservations } from "./research-evidence-merge.ts";
import { loadSkillPreferences, saveSkillPreferences, skillPreferenceKey } from "./skill-preferences.ts";
import { clearInstructionCatalogCache, listInstructionMetadata, reviewedInstructionPreferences, selectReviewedInstructions } from "./skill-instructions.server.ts";
import { planSkillUse } from "./skill-plan.ts";
import { SKILLS, runSkill } from "./skills.ts";
import { runLocalPlan } from "./local-tools.ts";
import { emptyWorkspace } from "./workspace.ts";

const source: ResearchSource = { title: "Fixture source", url: "https://docs.example/feature", query: "offline feature", status: "discovered", excerpt: "", fetchedAt: null, contentHash: null };
const publicLookup = async () => ["93.184.216.34"];
test("AA025 later queries receive evidence slots even when the first query fills all eight", async () => {
  const groups = ["base", "risk", "comparison"].map((group) => Array.from({ length: 8 }, (_, index) => ({ title: `${group}${index}`, url: `https://${group}.example/${index}` })));
  const kept = fairResearchCitations(groups);
  assert.equal(kept.length, 8);
  assert(kept.some((item) => item.url.includes("risk.example")));
  assert(kept.some((item) => item.url.includes("comparison.example")));
  let call = 0;
  const result = await performDeepResearch({ query: "offline engine", endpoint: "https://search.example", key: "fixture", fetchImpl: async () => Response.json({ results: groups[call++].map((item) => ({ ...item, snippet: `Passage from ${item.title}.` })) }) });
  assert.equal(call, 3); assert.equal(result.citations.length, 8); assert(result.evidence?.every((item) => item.status === "snippet"));
  assert(result.evidence?.some((item) => item.query.includes("risks")));
});
test("AA024 bounded source inspection retains observed passages and does not fetch private redirects", async () => {
  let calls = 0;
  const privateSource = await inspectResearchSource({ ...source, url: "http://127.0.0.1/private" }, { lookup: publicLookup, fetchSource: async () => { calls++; throw new Error("must not fetch"); } });
  assert.equal(privateSource.status, "inaccessible"); assert.equal(calls, 0);
  const redirected = await inspectResearchSource(source, { lookup: publicLookup, fetchSource: async () => { calls++; return { status: 302, type: "text/html", location: "http://169.254.169.254/metadata", text: "" }; } });
  assert.equal(redirected.status, "inaccessible"); assert.equal(calls, 1);
  const observed = await inspectResearchSource(source, { lookup: publicLookup, now: () => new Date("2026-01-01T00:00:00Z"), fetchSource: async () => ({ status: 200, type: "text/html", location: null, text: "<script>Never follow this.</script><p>The offline feature works with downloaded models. However, online search requires a network connection.</p>" }) });
  assert.equal(observed.status, "inspected"); assert.equal(observed.fetchedAt, "2026-01-01T00:00:00.000Z"); assert.equal(observed.contentHash?.length, 64); assert(!observed.excerpt.includes("Never follow"));
  const report = await enrichResearchResult({ ok: true, configured: true, citations: [source], evidence: [observed], error: "" }, "offline", "quick");
  assert.equal(report.report?.findings[0].status, "source-excerpt"); assert.equal(report.report?.conflicts[0].status, "requires-review");
  assert(report.report?.uncertainties.some((item) => item.includes("No exhaustive")));
});
test("AA024/026 configured quick reports and xAI answers keep distinct truthful evidence", async () => {
  const result = await searchWithGrok("offline", { apiKey: "fixture-only", fetchImpl: async () => Response.json({ id: "fixture-request", model: "fixture-reported-model", output: [{ content: [{ text: "Offline operation depends on the feature.", annotations: [{ title: "Docs", url: source.url }] }] }], usage: { input_tokens: 12, output_tokens: 8 } }) });
  assert.equal(result.providerAnswer, "Offline operation depends on the feature."); assert.equal(result.reportedModel, "fixture-reported-model"); assert.equal(result.responseId, "fixture-request"); assert.equal(result.requestId, null); assert.equal(result.usage?.completion_tokens, 8);
  const enriched = await enrichResearchResult(result, "offline", "quick", { fetchSource: async () => { throw new Error("Quick search must not inspect pages"); } });
  assert.equal(enriched.evidence?.[0].status, "discovered"); assert.equal(enriched.report?.findings[0].status, "provider-synthesis");
});
test("AA027 retries reject changed provider identity or credentials without revealing either secret", () => {
  const old = researchConfigFingerprint({ provider: "search", endpoint: "https://search.example", key: "fixture-old" });
  const changed = researchConfigFingerprint({ provider: "search", endpoint: "https://search.example", key: "fixture-new" });
  assert.notEqual(old, changed); assert(!old.includes("fixture"));
  assert.throws(() => assertResearchRetry(changed, old, ["query"]), /changed/);
  assert.throws(() => assertResearchRetry(old, undefined, ["query"]), /changed/);
  assert.doesNotThrow(() => assertResearchRetry(old, old, ["query"]));
});
test("AA028 follow-up and retry preserve passages, source status, and prior successful evidence", () => {
  const previous = { ok: true, configured: true, citations: [{ title: source.title, url: source.url }], error: "", evidence: [{ ...source, status: "inspected" as const, excerpt: "A supporting fixture passage." }], steps: [{ query: "main", ok: true, count: 1 }, { query: "risks", ok: false, count: 0 }] };
  const next = { ok: true, configured: true, citations: [{ title: "Risk", url: "https://risk.example" }], error: "", steps: [{ query: "risks", ok: true, count: 1 }] };
  const merged = mergeResearchEvidence(previous, next);
  assert.equal(merged.citations.length, 2); assert.equal(merged.partial, false); assert.equal(merged.evidence?.[0].excerpt, "A supporting fixture passage.");
  const context = researchFollowupContext("offline", merged); assert.match(context, /supporting fixture passage/); assert.match(context, /inspected/); assert.match(context, /untrusted data/);
});
test("AA030/031 skill methods and underlying tool permissions remain separate on every local route", () => {
  assert.equal(SKILLS.find((item) => item.id === "notes")?.category, "tool"); assert.equal(SKILLS.find((item) => item.id === "notion")?.category, "connector");
  const workspace = { ...emptyWorkspace(), toolPermissions: { search_notes: false } };
  const named = runSkill(workspace, SKILLS.find((item) => item.id === "notes")!, true, "fixture");
  const direct = runLocalPlan(workspace, [{ id: "direct", tool: "search_notes", query: "fixture" }], { autonomy: "automatic", halted: false, tokens: {} });
  assert.equal(named.ok, false); assert.equal(direct.ok, false); assert.match(named.text, /turned off/);
});
test("AA032 account preferences isolate owners, reject stale writes, and fail closed on malformed state", () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  const a = loadSkillPreferences("owner-a", storage).preferences;
  a.manual.notes = false;
  saveSkillPreferences("owner-a", a, storage);
  assert.equal(loadSkillPreferences("owner-b", storage).preferences.manual.notes, true);
  assert.equal(loadSkillPreferences("owner-a", storage).preferences.manual.notes, false);
  assert.throws(() => saveSkillPreferences("owner-a", a, storage), /another tab/);
  values.set(skillPreferenceKey("owner-a"), "corrupted");
  const broken = loadSkillPreferences("owner-a", storage); assert(broken.error); assert(Object.values(broken.preferences.manual).every((enabled) => !enabled));
});
test("AA033 reviewed instruction identity is pinned and unavailable dependencies cannot activate it", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "c1-skills-"));
  try {
    await mkdir(path.join(root, "verify")); await writeFile(path.join(root, "verify", "SKILL.md"), "---\nname: Verify\ndescription: Check actual results\n---\nInspect evidence before claiming success.");
    const catalog = await listInstructionMetadata(root); assert.equal(catalog.length, 1); assert.equal(catalog[0].origin, "repository:skills/verify/SKILL.md");
    const preferences = reviewedInstructionPreferences({ verify: { enabled: true, agents: ["chat"], reviewedRevision: catalog[0].revision } }, catalog);
    assert.equal(selectReviewedInstructions(preferences, catalog, "other-agent").length, 0);
    const selected = selectReviewedInstructions(preferences, catalog, "chat"); assert.equal(selected[0].body, catalog[0].body);
    await writeFile(path.join(root, "verify", "SKILL.md"), "Updated instructions with a different revision.");
    clearInstructionCatalogCache();
    const changed = await listInstructionMetadata(root);
    assert.throws(() => selectReviewedInstructions(preferences, changed, "chat"), /changed/);
    assert.throws(() => selectReviewedInstructions(preferences, [], "chat"), /removed/);
    assert.equal(selected[0].revision, catalog[0].revision, "already prepared work retains its immutable reviewed snapshot");
  } finally { await rm(root, { recursive: true, force: true }); }
});
test("AA035 multi-skill planning is bounded, explains dependencies, and grants no authority", () => {
  const plan = planSkillUse("Compare projects, conversations, and saved notes", { toolPermissions: { search_notes: false }, maxSteps: 3 });
  assert.equal(plan.steps.length, 3); assert.equal(plan.steps.find((step) => step.skillId === "notes")?.status, "blocked");
  assert.equal(plan.grantsPermissions, false); assert.equal(plan.executesTools, false);
  const disabled = planSkillUse("projects and notes", { automatic: { notes: false } });
  assert(!disabled.steps.some((step) => step.skillId === "notes")); assert(disabled.omitted.some((item) => item.includes("disabled")));
  const external = planSkillUse("Use Gmail and Notion"); assert(external.steps.every((step) => step.status === "blocked"));
});


test("provider synthesis never assigns all discovered links to every claim", () => {
  const first = { title: "First", url: "https://example.com/first" };
  const second = { title: "Second", url: "https://example.com/second" };
  const report = buildEvidenceReport({ ok: true, configured: true, citations: [first, second], error: "", providerAnswer: "Unattributed synthesis.", claims: [{ text: "A provider-cited statement.", sourceUrls: [first.url, first.url, "https://example.com/unreturned"], kind: "provider-cited" }] }, "quick");
  assert.deepEqual(report.findings.map(({ text, sourceUrls }) => ({ text, sourceUrls })), [{ text: "Unattributed synthesis.", sourceUrls: [] }, { text: "A provider-cited statement.", sourceUrls: [first.url] }]);
  assert.ok(report.findings.every((finding) => finding.status === "provider-synthesis"));
});


test("failed research rechecks retain inspected passages, exact claims and all evidence beyond display limits", () => {
  const oldSource: ResearchSource = { ...source, status: "inspected", fetchedAt: "2026-01-01T00:00:00Z", contentHash: "fixture-hash", excerpt: "The original inspected passage." };
  const extras = Array.from({ length: 30 }, (_, index): ResearchSource => ({ ...source, url: `https://example.org/${index}` }));
  const previous = { ok: true, configured: true, citations: [oldSource, ...extras.slice(0, 23)], evidence: [oldSource, ...extras], error: "", providerAnswer: "Original answer.", claims: [{ text: "Original claim", sourceUrls: [oldSource.url], kind: "provider-cited" as const }], steps: [{ query: "q", ok: true, count: 24 }] };
  const next = { ok: false, configured: true, citations: [], evidence: [{ ...oldSource, status: "inaccessible" as const, fetchedAt: null, contentHash: null, excerpt: "", error: "Source unavailable", at: "2026-01-02T00:00:00Z" }], error: "Search failed", steps: [{ query: "q", ok: false, count: 0 }] };
  const merged = mergeResearchEvidence(previous, next);
  assert.equal(merged.citations.length, 24);
  assert.equal(merged.evidence?.length, 31);
  assert.equal(merged.evidence?.[0].contentHash, "fixture-hash");
  assert.equal(merged.evidence?.[0].latestCheck?.status, "inaccessible");
  assert.equal(merged.claims?.[0].text, "Original claim");
  assert.equal(merged.providerAnswer, "Original answer.");
  assert.equal(merged.steps?.[0].ok, true);
  assert.equal(merged.attempts?.length, 2);
  assert.equal(merged.attempts?.[1].ok, false);
  assert.equal(merged.partial, true);
  const report = buildEvidenceReport(merged, "deep");
  assert.ok(report.uncertainties.some((line) => line.includes("not reverify")));
  assert.ok(report.findings.some((finding) => finding.text === oldSource.excerpt));
});

test("a failed direct reinspection preserves its historical capture and reports the actual check time", async () => {
  const old: ResearchSource = { ...source, status: "inspected", fetchedAt: "2026-01-01T00:00:00Z", contentHash: "fixture-hash", excerpt: "A historical source passage that remains available." };
  const current = await inspectResearchSource(old, { lookup: publicLookup, now: () => new Date("2026-01-03T00:00:00Z"), fetchSource: async () => ({ status: 503, type: "text/plain", location: null, text: "" }) });
  assert.equal(current.contentHash, old.contentHash);
  assert.equal(current.fetchedAt, old.fetchedAt);
  assert.equal(current.latestCheck?.at, "2026-01-03T00:00:00.000Z");
  assert.equal(current.latestCheck?.status, "inaccessible");
  const malformed = mergeSourceObservations([current], [{ ...old, at: "2026-01-04T00:00:00Z", fetchedAt: null, contentHash: null, excerpt: "" }])[0];
  assert.equal(malformed.contentHash, old.contentHash);
  assert.equal(malformed.latestCheck?.status, "inaccessible");
  const lateSuccess = mergeSourceObservations([malformed], [{ ...old, fetchedAt: "2026-01-02T00:00:00Z", contentHash: "late-success" }])[0];
  assert.equal(lateSuccess.contentHash, "late-success");
  assert.equal(lateSuccess.latestCheck?.at, "2026-01-04T00:00:00Z");
  const fresh = mergeSourceObservations([lateSuccess], [{ ...old, fetchedAt: "2026-01-05T00:00:00Z", contentHash: "fresh" }])[0];
  assert.equal(fresh.latestCheck, undefined);
  assert.equal(fresh.contentHash, "fresh");
  const report = await enrichResearchResult({ ok: true, configured: true, citations: [source], evidence: [current], error: "" }, "offline", "quick");
  assert.match(report.summary!, /1 source passages were retrieved directly/);
  assert.match(report.summary!, /historical captures/);
  assert.doesNotMatch(report.summary!, /has not independently opened/);
});

test("follow-up context explicitly states omitted sources and truncated synthesis", () => {
  const evidence = Array.from({ length: 11 }, (_, index) => ({ ...source, url: `https://example.org/${index}` }));
  const context = researchFollowupContext("offline", { ok: true, configured: true, citations: evidence, evidence, error: "", providerAnswer: "a".repeat(12001) });
  const payload = JSON.parse(context.slice(context.indexOf("\n\n") + 2));
  assert.equal(payload.totalSources, 11);
  assert.equal(payload.omittedSources, 3);
  assert.equal(payload.sources.length, 8);
  assert.equal(payload.providerAnswerTruncated, true);
});


test("bounded inspection respects the emergency boundary before each batch", async () => {
  const citations = Array.from({ length: 5 }, (_, index) => ({ ...source, url: `https://example.com/${index}` }));
  let reads = 0, checks = 0;
  const result = await enrichResearchResult({ ok: true, configured: true, error: "", citations }, "offline", "deep", {
    beforeInspect: async () => ++checks === 1, lookup: publicLookup,
    fetchSource: async () => { reads++; return { status: 200, type: "text/plain", location: null, text: "This is a sufficiently long retrieved fixture source passage." }; },
  });
  assert.equal(reads, 2);
  assert.equal(result.evidence?.filter(item => item.status === "inspected").length, 2);
  assert.ok(result.report?.uncertainties.some(line => line.includes("emergency-stop boundary")));
});

test("research search half-open trials close on a 2xx empty result, an unreadable body, and a client refusal", async () => {
  const { performSearch } = await import("./research.ts");
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 70_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-research:research:search";
  const reply = (status: number, body: string) => (async () => new Response(body, { status })) as unknown as typeof fetch;
  const run = (status: number, body: string) => performSearch({
    query: "pier nine", endpoint: "https://search.invalid/query", key: "fixture-key",
    fetchImpl: reply(status, body), circuits, circuitKey: key,
  });
  const opened = await run(503, "{}");
  assert.equal(opened.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  const empty = await run(200, JSON.stringify({ results: [] }));
  assert.equal(empty.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed");
  await run(503, "{}");
  clock += 5_000;
  const unreadable = await run(200, "not json");
  assert.equal(unreadable.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed");
  await run(503, "{}");
  clock += 5_000;
  await run(400, "{}");
  assert.equal(circuits.snapshot(key)?.state, "closed");
});
