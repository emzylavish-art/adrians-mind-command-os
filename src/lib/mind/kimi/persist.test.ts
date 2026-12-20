import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { fileRevision } from "./file-revision.ts";
import { forgetWorkspaceFile, persistWorkspaceFileOperation, renameWorkspaceFile, saveWorkspaceFile, type KimiFileWriteIntent } from "./persist.ts";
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
  for (const name of ["0008_kimi_runtime.sql", "0009_kimi_files.sql", "0047_kimi_file_write_receipts.sql"]) {
    await db.exec(await readFile(new URL("../../../../migrations/" + name, import.meta.url), "utf8"));
  }
}

const create = (operationId: string, expectedMissing = true): KimiFileWriteIntent => ({
  operationId, expectedMissing, expectedRevision: null, expectedGeneration: 0,
});
const update = (operationId: string, content: string, expectedGeneration = 1): KimiFileWriteIntent => ({
  operationId, expectedMissing: false, expectedRevision: fileRevision(content), expectedGeneration,
});

test("file artifact, generation, immutable receipt and runtime readiness commit atomically", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await schema(db);
  const sql = adapter(db);
  const result = await persistWorkspaceFileOperation("owner-a", "src/app.ts", "revision A", create("session-a:1"), sql);
  assert.equal(result.status, "committed");
  if (result.status !== "committed") return;
  assert.equal(result.receipt.generation, 1);
  const file = await sql.query<{ text_copy: string; generation: number }>(
    "select text_copy,generation from mind_kimi_file where user_id=$1 and path=$2", ["owner-a", "src/app.ts"],
  );
  const state = await sql.query<{ generation: number; revision: string }>(
    "select generation,revision from mind_kimi_file_write_state where user_id=$1 and path=$2", ["owner-a", "src/app.ts"],
  );
  const receipt = await sql.query<{ operation_id: string; expected_generation: number; generation: number; result_revision: string }>(
    "select operation_id,expected_generation,generation,result_revision from mind_kimi_file_write_receipt where user_id=$1", ["owner-a"],
  );
  const runtime = await sql.query<{ status: string }>(
    "select status from mind_kimi_runtime where user_id=$1 and id='hosted'", ["owner-a"],
  );
  assert.deepEqual(file, [{ text_copy: "revision A", generation: 1 }]);
  assert.deepEqual(state, [{ generation: 1, revision: fileRevision("revision A") }]);
  assert.deepEqual(receipt.map(row => ({ ...row, expected_generation: Number(row.expected_generation), generation: Number(row.generation) })), [{ operation_id: "session-a:1", expected_generation: 0, generation: 1, result_revision: fileRevision("revision A") }]);
  assert.deepEqual(runtime, [{ status: "ready" }]);
});

test("lost acknowledgement replays the original receipt and never overwrites a later generation", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await schema(db);
  const sql = adapter(db);
  let loseAck = true;
  const lostAckSql = {
    query: sql.query,
    transaction: async (fn: (tx: Sql) => Promise<unknown>) => {
      const result = await sql.transaction!(fn);
      if (loseAck) { loseAck = false; throw new Error("simulated response loss after commit"); }
      return result;
    },
  } as unknown as Sql;

  const firstIntent = create("session-a:write-1");
  const first = await persistWorkspaceFileOperation("owner-a", "note.txt", "A", firstIntent, lostAckSql);
  assert.equal(first.status, "unknown", "the caller must not claim success when the commit acknowledgement is lost");

  const recovered = await persistWorkspaceFileOperation("owner-a", "note.txt", "A", firstIntent, sql);
  assert.equal(recovered.status, "replayed");
  if (recovered.status !== "replayed") return;
  assert.equal(recovered.current, true);
  assert.equal(recovered.receipt.generation, 1);

  const second = await persistWorkspaceFileOperation("owner-a", "note.txt", "B", update("session-a:write-2", "A"), sql);
  assert.equal(second.status, "committed");
  if (second.status !== "committed") return;
  assert.equal(second.receipt.generation, 2);

  const historical = await persistWorkspaceFileOperation("owner-a", "note.txt", "A", firstIntent, sql);
  assert.equal(historical.status, "replayed");
  if (historical.status !== "replayed") return;
  assert.equal(historical.current, false);
  assert.equal(historical.receipt.generation, 1);
  const current = await sql.query<{ text_copy: string; generation: number }>(
    "select text_copy,generation from mind_kimi_file where user_id=$1 and path=$2", ["owner-a", "note.txt"],
  );
  assert.deepEqual(current, [{ text_copy: "B", generation: 2 }]);
});

test("same operation ID with changed payload is rejected and owner namespaces are isolated", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await schema(db);
  const sql = adapter(db);
  const intent = create("same-id");
  const first = await persistWorkspaceFileOperation("owner-a", "a.txt", "alpha", intent, sql);
  assert.equal(first.status, "committed");
  const changed = await persistWorkspaceFileOperation("owner-a", "a.txt", "tampered", intent, sql);
  assert.equal(changed.status, "conflict");
  const otherPath = await persistWorkspaceFileOperation("owner-a", "b.txt", "alpha", intent, sql);
  assert.equal(otherPath.status, "conflict", "an operation ID cannot be replayed onto another path");
  const otherOwner = await persistWorkspaceFileOperation("owner-b", "a.txt", "beta", intent, sql);
  assert.equal(otherOwner.status, "committed");
  const rows = await sql.query<{ user_id: string; text_copy: string }>(
    "select user_id,text_copy from mind_kimi_file order by user_id",
  );
  assert.deepEqual(rows, [{ user_id: "owner-a", text_copy: "alpha" }, { user_id: "owner-b", text_copy: "beta" }]);
});

test("stale expected revision cannot overwrite a newer account file", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await schema(db);
  const sql = adapter(db);
  await persistWorkspaceFileOperation("owner-a", "note.txt", "A", create("write-A"), sql);
  const b = await persistWorkspaceFileOperation("owner-a", "note.txt", "B", update("write-B", "A"), sql);
  assert.equal(b.status, "committed");
  const staleIntent = update("stale-write", "A");
  const stale = await persistWorkspaceFileOperation("owner-a", "note.txt", "stale A", staleIntent, sql);
  assert.equal(stale.status, "conflict");
  const retry = await persistWorkspaceFileOperation("owner-a", "note.txt", "stale A", staleIntent, sql);
  assert.equal(retry.status, "conflict", "a rejected operation ID remains a durable conflict, not a stranded pending receipt");
  const current = await sql.query<{ text_copy: string }>("select text_copy from mind_kimi_file where user_id=$1 and path=$2", ["owner-a", "note.txt"]);
  assert.deepEqual(current, [{ text_copy: "B" }]);
});

test("runtime readiness failure rolls back file bytes and the receipt", async (t) => {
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
  const result = await persistWorkspaceFileOperation("owner-a", "src/app.ts", "must roll back", create("rollback:1"), sql);
  assert.equal(result.status, "unknown");
  const files = await sql.query<{ count: number }>("select count(*)::int as count from mind_kimi_file where user_id=$1", ["owner-a"]);
  const receipts = await sql.query<{ count: number }>("select count(*)::int as count from mind_kimi_file_write_receipt where user_id=$1", ["owner-a"]);
  assert.equal(files[0]?.count, 0);
  assert.equal(receipts[0]?.count, 0);
});

test("legacy saveWorkspaceFile also commits artifact and runtime health in one transaction", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await schema(db);
  const sql = adapter(db);
  assert.equal(await saveWorkspaceFile("owner-a", "legacy.txt", "legacy", sql), true);
  const file = await sql.query<{ generation: number }>("select generation from mind_kimi_file where user_id=$1 and path=$2", ["owner-a", "legacy.txt"]);
  const state = await sql.query<{ generation: number }>("select generation from mind_kimi_file_write_state where user_id=$1 and path=$2", ["owner-a", "legacy.txt"]);
  assert.deepEqual(file, [{ generation: 1 }]);
  assert.deepEqual(state, [{ generation: 1 }]);
});

test("legacy saveWorkspaceFile rolls back its artifact when runtime readiness fails", async (t) => {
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
  assert.equal(await saveWorkspaceFile("owner-a", "legacy.txt", "must roll back", sql), false);
  const files = await sql.query<{ count: number }>("select count(*)::int as count from mind_kimi_file where user_id=$1", ["owner-a"]);
  assert.equal(files[0]?.count, 0);
});

test("legacy hosted rename and delete advance generation state and invalidate historical receipts", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await schema(db);
  const sql = adapter(db);
  assert.equal(await saveWorkspaceFile("owner-a", "before.txt", "A", sql), true);
  assert.equal(await renameWorkspaceFile("owner-a", "before.txt", "after.txt", sql), true);
  const afterRename = await sql.query<{ path: string; generation: number }>(
    "select path,generation from mind_kimi_file where user_id=$1", ["owner-a"],
  );
  const sourceState = await sql.query<{ generation: number; revision: string | null }>(
    "select generation,revision from mind_kimi_file_write_state where user_id=$1 and path=$2", ["owner-a", "before.txt"],
  );
  const destState = await sql.query<{ generation: number; revision: string | null }>(
    "select generation,revision from mind_kimi_file_write_state where user_id=$1 and path=$2", ["owner-a", "after.txt"],
  );
  assert.deepEqual(afterRename.map(row => ({ ...row, generation: Number(row.generation) })), [{ path: "after.txt", generation: 2 }]);
  assert.deepEqual(sourceState.map(row => ({ ...row, generation: Number(row.generation) })), [{ generation: 2, revision: null }]);
  assert.deepEqual(destState.map(row => ({ ...row, generation: Number(row.generation) })), [{ generation: 2, revision: fileRevision("A") }]);
  assert.equal(await forgetWorkspaceFile("owner-a", "after.txt", sql), true);
  const deletedState = await sql.query<{ generation: number; revision: string | null }>(
    "select generation,revision from mind_kimi_file_write_state where user_id=$1 and path=$2", ["owner-a", "after.txt"],
  );
  assert.deepEqual(deletedState.map(row => ({ ...row, generation: Number(row.generation) })), [{ generation: 3, revision: null }]);
});
