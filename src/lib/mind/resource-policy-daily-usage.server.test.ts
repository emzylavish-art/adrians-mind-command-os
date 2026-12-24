import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../db.ts";
import { getResourcePolicyDailyUsage } from "./resource-governor.server.ts";

function adapter(pg: PGlite): Sql {
  const sql = (async () => { throw new Error("Tagged SQL is not used by this test adapter."); }) as unknown as Sql;
  sql.query = async <T>(query: string, params: unknown[] = []) => (await pg.query(query, params)).rows as T[];
  return sql;
}

test("daily Resource Policy usage uses the UTC day and counts only the authenticated owner's active leases", async () => {
  const pg = new PGlite();
  await pg.waitReady;
  try {
    await pg.exec("create table mind_turn_receipt(user_id text, operation_id text, expires_at timestamptz)");
    await pg.exec(readFileSync(new URL("../../../migrations/0018_c1_resource_authority.sql", import.meta.url), "utf8"));
    const db = adapter(pg);
    const now = new Date("2026-12-15T00:05:00.000Z");
    await db.query("insert into mind_resource_day(owner_id,day,calls,tokens,reserved_usd_micros,calculated_usd_micros) values($1,$2,$3,$4,$5,$6)", ["owner-a", "2026-12-15", 8, 450, 12000000, 3500000]);
    await db.query("insert into mind_resource_day(owner_id,day,calls,tokens,reserved_usd_micros,calculated_usd_micros) values($1,$2,$3,$4,$5,$6)", ["owner-a", "2026-12-14", 99, 999, 99000000, 0]);
    await db.query("insert into mind_resource_day(owner_id,day,calls,tokens,reserved_usd_micros,calculated_usd_micros) values($1,$2,$3,$4,$5,$6)", ["owner-b", "2026-12-15", 100, 1000, 1000000, 0]);
    for (const [owner, operation, minutesAgo] of [["owner-a", "active-a", 4], ["owner-a", "expired-a", 11], ["owner-b", "active-b", 4]] as const) {
      await db.query("insert into mind_resource_operation(owner_id,operation_id,task_id,provider,model,day,status,created_at) values($1,$2,'task','provider','model','2026-12-15','reserved',$3)", [owner, operation, new Date(now.getTime() - minutesAgo * 60_000).toISOString()]);
    }

    const usage = await getResourcePolicyDailyUsage("owner-a", db, now);
    assert.equal(usage.day, "2026-12-15");
    assert.equal(usage.calls, 8);
    assert.equal(String(usage.tokens), "450");
    assert.equal(String(usage.reservedUsdMicros), "12000000");
    assert.equal(String(usage.calculatedUsdMicros), "3500000");
    assert.equal(usage.active, 1);

    const other = await getResourcePolicyDailyUsage("owner-b", db, now);
    assert.equal(other.calls, 100);
    assert.equal(other.active, 1);
    const empty = await getResourcePolicyDailyUsage("owner-empty", db, now);
    assert.equal(empty.calls, 0);
    assert.equal(String(empty.tokens), "0");
    assert.equal(String(empty.reservedUsdMicros), "0");
    assert.equal(String(empty.calculatedUsdMicros), "0");
    assert.equal(empty.active, 0);
  } finally {
    await pg.close();
  }
});
