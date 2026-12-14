import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../db.ts";
import { runQueueTransfer } from "./queue-transfer.server.ts";
import { createHash } from "node:crypto";

test("durable queue claim protects the only stored copy and permits reviewed recovery takeover", async () => {
  const pg = new PGlite();
  await pg.waitReady;
  try {
    await pg.exec('create table "user"(id text primary key); create table mind_snapshot(user_id text primary key,payload jsonb); insert into "user" values (\'owner\'),(\'other\')');
    await pg.exec(readFileSync(new URL("../../../migrations/0025_composer_queue_transfer.sql", import.meta.url), "utf8"));
    function adapter(client: { query: (q: string, p?: unknown[]) => Promise<{ rows: unknown[] }> }): Sql {
      const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) => (await client.query(strings.reduce((text, part, i) => text + (i ? "$" + i : "") + part, ""), values)).rows) as Sql;
      sql.query = async <T>(q: string, p: unknown[] = []) => (await client.query(q, p)).rows as T[];
      return sql;
    }
    const sql = adapter(pg); sql.transaction = fn => pg.transaction(tx => fn(adapter(tx)));
    const scope = { kind: "home" };
    const id = "e210657b-89a8-4afd-926d-77f3dd2e1d49";
    const claimId = "b210657b-89a8-4afd-926d-77f3dd2e1d49";
    const replacement = "c210657b-89a8-4afd-926d-77f3dd2e1d49";
    const request = (action: string, extra: Record<string, unknown> = {}, owner = "owner") => runQueueTransfer(sql, owner, { scope, action, id, ...extra });
    assert.equal((await request("save", { item: { id, text: "held", paused: true } })).status, 200);
    assert.equal((await request("claim", { claimId }, "other")).status, 409);
    assert.equal((await request("claim", { claimId })).status, 200);
    assert.equal((await request("cancel")).status, 409);
    assert.equal((await request("claim", { claimId: replacement })).status, 409);
    const revision = createHash("md5").update(claimId).digest("hex");
    assert.equal((await request("reclaim", { claimId: replacement, claimRevision: revision })).status, 409);
    assert.equal((await request("reclaim", { claimId: replacement, confirmed: true, claimRevision: "stale" })).status, 409);
    const recovered = await request("reclaim", { claimId: replacement, confirmed: true, claimRevision: revision });
    assert.equal(recovered.status, 200);
    assert.equal((await request("finish", { claimId })).status, 409);
    assert.equal((await request("claim", { claimId: replacement })).status, 200);
    assert.equal((await request("finish", { claimId: replacement })).status, 200);
    assert.equal((await request("finish", { claimId: replacement })).status, 200);
    assert.equal((await request("reclaim", { claimId, confirmed: true, claimRevision: revision })).status, 409);
  } finally { await pg.close(); }
});
