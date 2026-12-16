import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../db.ts";
import { resourceLedgerPage } from "./resource-governor.server.ts";

function adapter(pg: PGlite): Sql {
  const sql = (async () => { throw new Error("Tagged SQL is not used by this test adapter."); }) as unknown as Sql;
  sql.query = async <T>(query: string, params: unknown[] = []) => (await pg.query(query, params)).rows as T[];
  return sql;
}

test("resource ledger pages are stable, capped, and isolated to the requested account", async () => {
  const pg = new PGlite();
  await pg.waitReady;
  try {
    await pg.exec("create table mind_turn_receipt(user_id text, operation_id text, expires_at timestamptz)");
    await pg.exec(readFileSync(new URL("../../../migrations/0018_c1_resource_authority.sql", import.meta.url), "utf8"));
    const db = adapter(pg);
    const base = Date.parse("2026-01-01T00:00:00.000Z");
    for (let index = 0; index < 205; index++) {
      const operationId = `op-${String(index).padStart(3, "0")}`;
      const createdAt = new Date(base + Math.floor(index / 2) * 1000).toISOString();
      await db.query("insert into mind_resource_operation(owner_id,operation_id,task_id,provider,model,day,created_at) values($1,$2,$3,$4,$5,$6,$7)", ["owner-a", operationId, `task-${index}`, "provider", "model", "2026-01-01", createdAt]);
    }
    await db.query("insert into mind_resource_operation(owner_id,operation_id,task_id,provider,model,day,created_at) values($1,$2,$3,$4,$5,$6,$7)", ["owner-b", "other-owner-row", "task-x", "provider", "model", "2026-01-01", new Date(base + 100_000).toISOString()]);

    const first = await resourceLedgerPage("owner-a", undefined, db);
    assert.equal(first.operations.length, 100);
    assert.equal(first.hasMore, true);
    assert.ok(first.nextCursor);
    assert.equal(first.operations[0]?.operation_id, "op-204");
    assert.equal(first.operations.at(-1)?.operation_id, "op-105");

    const second = await resourceLedgerPage("owner-a", first.nextCursor!, db);
    assert.equal(second.operations.length, 100);
    assert.equal(second.hasMore, true);
    assert.ok(second.nextCursor);
    assert.equal(second.operations[0]?.operation_id, "op-104");
    assert.equal(second.operations.at(-1)?.operation_id, "op-005");

    const third = await resourceLedgerPage("owner-a", second.nextCursor!, db);
    assert.equal(third.operations.length, 5);
    assert.equal(third.hasMore, false);
    assert.equal(third.nextCursor, null);
    assert.equal(third.operations.at(-1)?.operation_id, "op-000");

    const ids = [...first.operations, ...second.operations, ...third.operations].map((row) => row.operation_id);
    assert.equal(ids.length, 205);
    assert.equal(new Set(ids).size, 205);
    assert.equal(ids.includes("other-owner-row"), false);
  } finally {
    await pg.close();
  }
});

test("resource ledger rejects malformed and oversized cursors before querying", async () => {
  let queries = 0;
  const db = {
    query: async () => { queries++; return []; },
  } as unknown as Sql;
  await assert.rejects(resourceLedgerPage("owner-a", "not-a-date|operation", db), /Invalid resource ledger cursor/);
  await assert.rejects(resourceLedgerPage("owner-a", `${"x".repeat(290)}|operation`, db), /Invalid resource ledger cursor/);
  await assert.rejects(resourceLedgerPage("owner-a", `${new Date().toISOString()}|${"x".repeat(121)}`, db), /Invalid resource ledger cursor/);
  assert.equal(queries, 0);
});
