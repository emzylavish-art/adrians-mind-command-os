import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Sql } from "../db.ts";
import { editResearchMetadata, listResearchReports, saveResearchReport } from "./research-library.server.ts";

describe("research-library.server invariants", () => {
  it("refuses blank owner ids and missing expectedRevision on update before opening a transaction", async () => {
    let txOpened = false;
    const db = {
      query: async () => [],
      transaction: async () => { txOpened = true; return null; },
    } as unknown as Sql;

    await assert.rejects(() => saveResearchReport("   ", { question: "Q", result: { ok: true, configured: true, citations: [], error: "" } }, db), /Sign in is required/);
    await assert.rejects(() => saveResearchReport("owner-1", { question: "Q", reportId: "rep-1", result: { ok: true, configured: true, citations: [], error: "" } }, db), /A current report revision is required/);
    await assert.rejects(() => saveResearchReport("owner-1", { question: "Q", reportId: "rep-1", expectedRevision: 0, result: { ok: true, configured: true, citations: [], error: "" } }, db), /A current report revision is required/);
    assert.equal(txOpened, false);
  });

  it("rejects malformed pagination cursors and invalid metadata inputs", async () => {
    const db = { query: async () => [] } as unknown as Sql;
    await assert.rejects(() => listResearchReports("owner-1", { before: "not-a-cursor" }, db), /Invalid research page cursor/);
    await assert.rejects(() => editResearchMetadata("owner-1", "rep-1", 0, { archived: true }, db), /A current report revision is required/);
    await assert.rejects(() => editResearchMetadata("owner-1", "rep-1", 1, { tags: Array(13).fill("t") }, db), /twelve tags/);
    await assert.rejects(() => editResearchMetadata("owner-1", "rep-1", 1, { archived: "yes" }, db), /boolean/);
  });

  it("saves a versioned report atomically and deduplicates trimmed tags", async () => {
    const queries: { sql: string; params: unknown[] }[] = [];
    const tx = {
      query: async (sql: string, params: unknown[] = []) => {
        queries.push({ sql, params });
        return [];
      },
    };
    const db = {
      query: async () => [],
      transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx),
    } as unknown as Sql;

    const saved = await saveResearchReport("owner-1", {
      question: "  How do migrations track state? ",
      tags: [" db ", "db", "", "migrations"],
      result: { ok: true, configured: true, citations: [], error: "" },
    }, db);

    assert.ok(saved.reportId);
    assert.equal(saved.revision, 1);
    assert.equal(queries.length, 2);
    assert.equal(queries[0]!.params[2], "How do migrations track state?");
    assert.deepEqual(JSON.parse(String(queries[0]!.params[3])), ["db", "migrations"]);
    assert.match(queries[1]!.sql, /insert into mind_research_report_version/);
  });
});
