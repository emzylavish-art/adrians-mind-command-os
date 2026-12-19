import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { saveWorkspaceFile } from "./persist.ts";
import type { Sql } from "../../db.ts";

function adapter(driver: Pick<PGlite, "query">): Sql {
  const sql = {
    query: async <T>(text: string, params: unknown[] = []) => (await driver.query<T>(text, params)).rows,
  } as Sql;
  if (typeof (driver as PGlite).transaction === "function") {
    sql.transaction = (fn) => (driver as PGlite).transaction((tx) => fn(adapter(tx)));
  }
  return sql;
}

async function schema(db: PGlite) {
  await db.exec(await readFile(new URL("../../../../migrations/0008_kimi_runtime.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../../../../migrations/0009_kimi_files.sql", import.meta.url), "utf8"));
}

test("workspace file and durable runtime readiness commit together", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await schema(db);
  const sql = adapter(db);

  assert.equal(await saveWorkspaceFile("owner-a", "src/app.ts", "first revision", sql), true);
  const files = await sql.query<{ text_copy: string; bytes: number }>(
    "select text_copy,bytes from mind_kimi_file where user_id=$1 and path=$2", ["owner-a", "src/app.ts"],
  );
  const runtime = await sql.query<{ target: string; version: string; status: string }>(
    "select target,version,status from mind_kimi_runtime where user_id=$1 and id='hosted'", ["owner-a"],
  );
  assert.deepEqual(files, [{ text_copy: "first revision", bytes: Buffer.byteLength("first revision") }]);
  assert.deepEqual(runtime, [{ target: "account-store", version: "durable", status: "ready" }]);
});

test("runtime readiness failure rolls back the preceding artifact upsert", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`create table mind_kimi_runtime (
    user_id text not null, id text not null, target text not null, version text not null default '',
    status text not null check (status <> 'ready'), lease_expires_at timestamptz,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
    primary key (user_id,id)
  )`);
  await schema(db);
  const sql = adapter(db);

  assert.equal(await saveWorkspaceFile("owner-a", "src/app.ts", "must roll back", sql), false);
  const files = await sql.query<{ count: number }>(
    "select count(*)::int as count from mind_kimi_file where user_id=$1 and path=$2", ["owner-a", "src/app.ts"],
  );
  const runtime = await sql.query<{ count: number }>(
    "select count(*)::int as count from mind_kimi_runtime where user_id=$1 and id='hosted'", ["owner-a"],
  );
  assert.equal(files[0]?.count, 0, "artifact must not remain committed after runtime readiness failed");
  assert.equal(runtime[0]?.count, 0);
});

test("persistence fails closed when the database adapter cannot provide transactions", async () => {
  let queries = 0;
  const sql = { query: async () => { queries += 1; return []; } } as unknown as Sql;
  assert.equal(await saveWorkspaceFile("owner-a", "src/app.ts", "unverified", sql), false);
  assert.equal(queries, 0);
});
