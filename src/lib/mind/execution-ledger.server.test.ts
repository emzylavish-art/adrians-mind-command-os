import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Sql } from "../db.ts";
import { EXECUTION_LEDGER_TTL_MS } from "./execution-ledger.ts";
import { issueDurableExecution, recordDurableExecution } from "./execution-ledger.server.ts";

describe("execution-ledger.server invariants", () => {
  it("refuses blank ownerId or blank tool identity before inserting", async () => {
    const db = { query: async () => [] } as unknown as Sql;
    await assert.rejects(() => issueDurableExecution(db, "   ", { tool: "notion", action: "chat", ok: true, detail: "ok" }), /Sign in is required/);
    await assert.rejects(() => issueDurableExecution(db, "owner-1", { tool: "  ", action: "chat", ok: true, detail: "ok" }), /tool identity is required/);
  });

  it("treats already-recorded receipts as idempotent success and refuses expired receipts", async () => {
    const makeDb = (row: { outcome: unknown; issued_at_ms: number; recorded_at: unknown }) => ({
      transaction: async (fn: (tx: { query: (sql: string) => Promise<unknown[]> }) => Promise<unknown>) =>
        fn({ query: async () => [row] }),
    }) as unknown as Sql;

    const already = await recordDurableExecution(
      makeDb({ outcome: { tool: "notion", action: "chat", ok: true, detail: "done" }, issued_at_ms: 1000, recorded_at: "2026-12-16T00:00:00Z" }),
      "owner-1",
      "exec-1",
      999_999_999,
    );
    assert.deepEqual(already, { ok: true });

    const expired = await recordDurableExecution(
      makeDb({ outcome: { tool: "notion", action: "chat", ok: true, detail: "done" }, issued_at_ms: 1000, recorded_at: null }),
      "owner-1",
      "exec-2",
      1000 + EXECUTION_LEDGER_TTL_MS + 1,
    );
    assert.equal(expired.ok, false);
    assert.match(expired.ok ? "" : expired.error, /expired/);
  });
});
