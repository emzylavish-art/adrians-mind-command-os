import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { persistWorkspaceFileOperation } from "../src/lib/mind/kimi/persist.ts";
import { fileRevision } from "../src/lib/mind/kimi/file-revision.ts";

const { Pool } = pg;
const connectionString = process.env.KIMI_TEST_DATABASE_URL;
if (!connectionString) {
  console.log("SKIP Kimi PostgreSQL concurrency tests: KIMI_TEST_DATABASE_URL is not configured.");
  process.exit(0);
}

const schema = "kimi_it_" + randomUUID().replaceAll("-", "");
const admin = new Pool({ connectionString });
let pool;
try {
  await admin.query(`create schema ${schema}`);
  pool = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 8 });

  for (const name of ["0008_kimi_runtime.sql", "0009_kimi_files.sql", "0047_kimi_file_write_receipts.sql"]) {
    const migration = await readFile(new URL("../migrations/" + name, import.meta.url), "utf8");
    await pool.query(migration);
  }

  const sql = {
    query: async (text, params = []) => (await pool.query(text, params)).rows,
    transaction: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const tx = { query: async (text, params = []) => (await client.query(text, params)).rows };
        const result = await fn(tx);
        await client.query("commit");
        return result;
      } catch (error) {
        try {
          await client.query("rollback");
        } catch {
          // Preserve the original transaction error if rollback also fails.
        }
        throw error;
      } finally {
        client.release();
      }
    },
  };

  const create = (operationId, expectedGeneration = 0) => ({
    operationId, expectedRevision: null, expectedGeneration, expectedMissing: true,
  });
  const update = (operationId, before, expectedGeneration) => ({
    operationId, expectedRevision: fileRevision(before), expectedGeneration, expectedMissing: false,
  });

  // Real independent PostgreSQL connections: only one competing stale write
  // may advance a given account/path generation.
  const first = await persistWorkspaceFileOperation("owner-a", "shared.txt", "A", create("create-A"), sql);
  assert.equal(first.status, "committed");
  assert.equal(first.receipt.generation, 1);
  assert.equal(first.receipt.expectedGeneration, 0);

  const competitors = await Promise.all([
    persistWorkspaceFileOperation("owner-a", "shared.txt", "B", update("race-B", "A", 1), sql),
    persistWorkspaceFileOperation("owner-a", "shared.txt", "C", update("race-C", "A", 1), sql),
  ]);
  assert.deepEqual(competitors.map((result) => result.status).sort(), ["committed", "conflict"]);
  const winner = (await sql.query("select text_copy,generation from mind_kimi_file where user_id=$1 and path=$2", ["owner-a", "shared.txt"]))[0];
  assert.ok(["B", "C"].includes(winner.text_copy));
  assert.equal(Number(winner.generation), 2);

  // Two connections retrying the same operation ID must converge on one
  // immutable receipt, not apply the write twice.
  const duplicateIntent = update("same-operation", winner.text_copy, 2);
  const duplicates = await Promise.all([
    persistWorkspaceFileOperation("owner-a", "shared.txt", "D", duplicateIntent, sql),
    persistWorkspaceFileOperation("owner-a", "shared.txt", "D", duplicateIntent, sql),
  ]);
  assert.deepEqual(duplicates.map((result) => result.status).sort(), ["committed", "replayed"]);
  assert.equal(duplicates[0].receipt.generation, 3);
  assert.equal(duplicates[1].receipt.generation, 3);
  assert.ok(duplicates.every((result) => result.current === true));

  // A reused ID cannot be rebound to another path or payload.
  const changedPayload = await persistWorkspaceFileOperation(
    "owner-a", "shared.txt", "different payload", update("same-operation", "D", 3), sql,
  );
  assert.equal(changedPayload.status, "conflict");
  const changedPath = await persistWorkspaceFileOperation(
    "owner-a", "other.txt", "D", create("create-A"), sql,
  );
  assert.equal(changedPath.status, "conflict");

  // Same operation IDs are isolated by owner.
  const otherOwner = await persistWorkspaceFileOperation("owner-b", "shared.txt", "owner B", create("create-A"), sql);
  assert.equal(otherOwner.status, "committed");

  // Simulate a lost acknowledgement after PostgreSQL COMMIT. The same ID
  // must recover the committed receipt without a second mutation.
  const lostAckSql = {
    ...sql,
    transaction: async (fn) => {
      await sql.transaction(fn);
      throw new Error("simulated acknowledgement loss after commit");
    },
  };
  const lost = await persistWorkspaceFileOperation("owner-a", "lost.txt", "durable", create("lost-ack"), lostAckSql);
  assert.equal(lost.status, "unknown");
  const recovered = await persistWorkspaceFileOperation("owner-a", "lost.txt", "durable", create("lost-ack"), sql);
  assert.equal(recovered.status, "replayed");
  assert.equal(recovered.current, true);
  assert.equal(recovered.receipt.generation, 1);

  // An A→B→A cycle still advances the generation; an old A snapshot is stale.
  await persistWorkspaceFileOperation("owner-a", "aba.txt", "A", create("aba-create"), sql);
  await persistWorkspaceFileOperation("owner-a", "aba.txt", "B", update("aba-B", "A", 1), sql);
  await persistWorkspaceFileOperation("owner-a", "aba.txt", "A", update("aba-A", "B", 2), sql);
  const staleA = await persistWorkspaceFileOperation("owner-a", "aba.txt", "stale", update("aba-stale", "A", 1), sql);
  assert.equal(staleA.status, "conflict");
  const aba = (await sql.query("select text_copy,generation from mind_kimi_file where user_id=$1 and path=$2", ["owner-a", "aba.txt"]))[0];
  assert.equal(aba.text_copy, "A");
  assert.equal(Number(aba.generation), 3);
  const historicalA = await persistWorkspaceFileOperation("owner-a", "aba.txt", "A", create("aba-create"), sql);
  assert.equal(historicalA.status, "replayed");
  assert.equal(historicalA.current, false);
  assert.equal(historicalA.receipt.generation, 1);

  // A failure after file/state writes but before receipt finalization must roll
  // the whole transaction back. The runtime trigger simulates a provider/store
  // failure at the final write in the transaction.
  await pool.query(`
    create function reject_rollback_owner_runtime() returns trigger language plpgsql as $$
    begin
      if new.user_id = 'rollback-owner' then raise exception 'simulated runtime failure'; end if;
      return new;
    end $$;
    create trigger reject_rollback_owner_runtime before insert or update on mind_kimi_runtime
    for each row execute function reject_rollback_owner_runtime();
  `);
  const rolledBack = await persistWorkspaceFileOperation("rollback-owner", "rollback.txt", "never commit", create("rollback"), sql);
  assert.equal(rolledBack.status, "unknown");
  const rollbackCounts = await sql.query(`
    select
      (select count(*)::int from mind_kimi_file where user_id='rollback-owner') as files,
      (select count(*)::int from mind_kimi_file_write_state where user_id='rollback-owner') as states,
      (select count(*)::int from mind_kimi_file_write_receipt where user_id='rollback-owner') as receipts
  `);
  assert.deepEqual(rollbackCounts[0], { files: 0, states: 0, receipts: 0 });

  const receipt = (await sql.query(
    "select expected_generation,generation,status from mind_kimi_file_write_receipt where user_id=$1 and operation_id=$2",
    ["owner-a", "create-A"],
  ))[0];
  assert.equal(Number(receipt.expected_generation), 0);
  assert.equal(Number(receipt.generation), 1);
  assert.equal(receipt.status, "committed");

  console.log("Kimi PostgreSQL concurrency tests passed: competing writes, duplicate IDs, owner isolation, payload/path binding, lost acknowledgement, ABA generation fencing, and transaction rollback.");
} finally {
  if (pool) await pool.end();
  await admin.query(`drop schema if exists ${schema} cascade`);
  await admin.end();
}
