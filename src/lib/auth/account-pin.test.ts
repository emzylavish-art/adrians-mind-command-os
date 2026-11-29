import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import type { Sql } from "../db.ts";
import {
  accountPinEnabled,
  authorizeAccountPin,
  reservePinManagement,
  saveAccountPin,
  validAccountPin,
} from "./account-pin.server.ts";

function adapter(db: PGlite | Transaction): Sql {
  const query: Sql["query"] = async <T>(statement: string, parameters?: unknown[]) =>
    (await db.query<T>(statement, parameters)).rows;
  const sql = Object.assign(() => { throw Error("Use the parameterized query adapter."); }, { query }) as Sql;
  if (db instanceof PGlite) sql.transaction = work => db.transaction(tx => work(adapter(tx)));
  return sql;
}

test("PIN preserves leading zeroes and accepts only six to twelve ASCII digits", () => {
  for (const pin of ["012345", "012345678901"]) assert.equal(validAccountPin(pin), true);
  for (const pin of [123456, "12345", "0123456789012", "123456\n", "１２３４５６", " 123456", null]) {
    assert.equal(validAccountPin(pin), false);
  }
});

test("PIN revision, throttles, and recovery stay scoped to the account in the database", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  for (const filename of ["0001_auth.sql", "0034_personal_account_pin.sql"]) {
    await db.exec(await readFile(new URL(`../../../migrations/${filename}`, import.meta.url), "utf8"));
  }
  await db.exec(`insert into "user"(id,name,email,"emailVerified") values
    ('owner','Owner','owner@example.invalid',true),('other','Other','other@example.invalid',true)`);
  const sql = adapter(db);
  const secret = "isolated-test-pepper";
  const pin = "019827";
  assert.equal(await accountPinEnabled(sql, "owner"), false);
  assert.equal(await authorizeAccountPin(sql, "owner", undefined, secret), "allowed");
  const revision = (await reservePinManagement(sql, "owner"))!;
  assert.equal(await reservePinManagement(sql, "owner"), revision);
  assert.equal(await saveAccountPin(sql, "owner", revision, pin, secret), true);
  assert.equal(await saveAccountPin(sql, "owner", revision, "129754", secret), false);
  assert.equal(await accountPinEnabled(sql, "owner"), true);
  assert.equal(await accountPinEnabled(sql, "other"), false);
  const [stored] = await sql.query<{ pin_hash: string }>("select pin_hash from mind_account_pin where user_id=$1", ["owner"]);
  assert.match(stored.pin_hash, /^[a-f0-9]{48}:[a-f0-9]{64}$/);
  assert.equal(await authorizeAccountPin(sql, "owner", undefined, secret), "required");
  assert.equal(await authorizeAccountPin(sql, "owner", pin, undefined), "unavailable");
  assert.equal(await authorizeAccountPin(sql, "owner", pin, "different-test-pepper"), "incorrect");
  assert.equal(await authorizeAccountPin(sql, "owner", pin, secret), "allowed");
  for (let attempt = 0; attempt < 4; attempt++) {
    assert.equal(await authorizeAccountPin(sql, "owner", "000000", secret), "incorrect");
  }
  assert.equal(await authorizeAccountPin(sql, "owner", "000000", secret), "locked");
  assert.equal(await authorizeAccountPin(sql, "owner", pin, secret), "locked");
  assert.equal(await authorizeAccountPin(sql, "other", undefined, secret), "allowed");
  await sql.query("update mind_account_pin set pin_locked_until=now() - interval '1 second' where user_id=$1", ["owner"]);
  assert.equal(await authorizeAccountPin(sql, "owner", "000000", secret), "incorrect");
  const attempts = await Promise.all(Array.from({ length: 6 }, () => reservePinManagement(sql, "owner")));
  assert.equal(attempts.filter(Boolean).length, 5);
  assert.equal(await reservePinManagement(sql, "owner"), undefined);
  assert.ok(await reservePinManagement(sql, "other"));
  await sql.query("update mind_account_pin set management_window_until=now() - interval '1 second' where user_id=$1", ["owner"]);
  const recoveryRevision = (await reservePinManagement(sql, "owner"))!;
  assert.equal(await saveAccountPin(sql, "owner", recoveryRevision, null, secret), true);
  assert.equal(await accountPinEnabled(sql, "owner"), false);
  assert.equal(await authorizeAccountPin(sql, "owner", undefined, secret), "allowed");
});
