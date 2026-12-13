import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { authSchemaSupport, readAuthSchemaSupport, type AuthSchemaRow } from "./auth-schema-gate.ts";

test("two-factor stays off unless both the column and table exist", () => {
  assert.deepEqual(authSchemaSupport(null), { available: false, core: false, twoFactor: false, twoFactorPartial: false, passkey: false });
  const core = { user_table: true, session_table: true, account_table: true, verification_table: true };
  assert.deepEqual(authSchemaSupport({ ...core, two_factor_column: true, two_factor_table: false, passkey_table: false }),
    { available: true, core: true, twoFactor: false, twoFactorPartial: true, passkey: false });
  assert.deepEqual(authSchemaSupport({ ...core, two_factor_column: true, two_factor_table: true, passkey_table: true }),
    { available: true, core: true, twoFactor: true, twoFactorPartial: false, passkey: true });
  assert.equal(authSchemaSupport({ ...core, user_table: false, two_factor_column: true, two_factor_table: true, passkey_table: true }).core, false);
  assert.equal(authSchemaSupport({ ...core, two_factor_column: false, two_factor_table: true, passkey_table: false }).twoFactorPartial, true);
  assert.equal(authSchemaSupport({ ...core, two_factor_column: false, two_factor_table: false, passkey_table: false }).twoFactorPartial, false);
});

test("a schema probe failure does not pretend the plugins are ready", async () => {
  assert.deepEqual(await readAuthSchemaSupport(async () => { throw new Error("database unavailable"); }),
    { available: false, core: false, twoFactor: false, twoFactorPartial: false, passkey: false });
  assert.deepEqual(await readAuthSchemaSupport(async () => ({ rows: [] })),
    { available: false, core: false, twoFactor: false, twoFactorPartial: false, passkey: false });
});


test("live auth schema probe recognizes the required Better Auth tables", async () => {
  const db = await PGlite.create();
  try {
    const probe = (sql: string) => db.query<Partial<AuthSchemaRow>>(sql).then(result => ({ rows: result.rows }));
    assert.equal((await readAuthSchemaSupport(probe)).core, false);
    await db.exec(await readFile(new URL("../../../migrations/0001_auth.sql", import.meta.url), "utf8"));
    const support = await readAuthSchemaSupport(probe);
    assert.deepEqual(support, {
      available: true, core: true, twoFactor: false, twoFactorPartial: false, passkey: false,
    });
  } finally {
    await db.close();
  }
});
