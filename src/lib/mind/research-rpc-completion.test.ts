import assert from "node:assert/strict";
import { test } from "node:test";
import { completeResearchRpc } from "./research-rpc-completion.server.ts";
import type { ResearchResult } from "./research.ts";
const result: ResearchResult = { ok: true, configured: true, error: "", citations: [{ title: "Fixture", url: "https://example.com/a" }], providerAnswer: "Provider synthesis.", summary: "Search coverage.", steps: [{ query: "fixture", ok: true, count: 1 }] };
const input = { owner: "fixture-owner", query: "fixture", result, deep: false, inspect: true, saveToAccount: true, previous: null, mayInspect: async () => false };
test("explicit Intelligence storage returns a durable receipt without rerunning the provider", async () => {
  let saves = 0;
  const returned = await completeResearchRpc(input, { save: async (owner, record) => { saves++; assert.equal(owner, "fixture-owner"); assert.equal(record.question, "fixture"); assert.equal(record.result.providerAnswer, "Provider synthesis."); return { reportId: "report-a", revision: 1 }; } });
  assert.equal(saves, 1);
  assert.equal(returned.persistence?.reportId, "report-a");
  assert.match(returned.summary!, /Provider synthesis/);
  const chat = await completeResearchRpc({ ...input, inspect: false, saveToAccount: false }, { save: async () => { throw Error("must not save"); } });
  assert.equal(chat.persistence, undefined);
});
test("account storage failure preserves evidence and a failed retry preserves prior durable coverage", async () => {
  const failed = await completeResearchRpc(input, { save: async () => { throw Error("fixture storage offline"); } });
  assert.equal(failed.ok, true);
  assert.equal(failed.persistence?.saved, false);
  assert.equal(failed.citations.length, 1);
  const previous = { reportId: "report-a", revision: 1, question: "fixture", result, tags: [], projectId: null, archived: false, createdAt: "", updatedAt: "" };
  const current: ResearchResult = { ok: false, configured: true, error: "Retry failed", citations: [], steps: [{ query: "other", ok: false, count: 0 }] };
  const returned = await completeResearchRpc({ ...input, result: current, previous }, { save: async (owner, record) => {
    assert.equal(record.reportId, "report-a"); assert.equal(record.expectedRevision, 1);
    assert.equal(record.result.citations.length, 1); assert.equal(record.result.attempts?.length, 2);
    assert.equal(record.result.steps?.some(step => !step.ok), true);
    return { reportId: "report-a", revision: 2 };
  } });
  assert.equal(returned.ok, false); assert.equal(returned.persistence?.revision, 2);
});


test("account storage preserves the reason source inspection stopped", async () => {
  const fixture = { ...result, report: { version: 1 as const, depth: "deep" as const, createdAt: "2026-01-01T00:00:00Z", findings: [], uncertainties: ["Fixture emergency-stop boundary."], conflicts: [], sourceDomains: 0, attemptedQueries: 1, unattemptedQueries: 0 } };
  await completeResearchRpc({ ...input, result: fixture, deep: true }, { enrich: async () => fixture, save: async (_owner, record) => {
    assert.ok(record.result.report?.uncertainties.includes("Fixture emergency-stop boundary."));
    return { reportId: "fixture", revision: 1 };
  } });
});
