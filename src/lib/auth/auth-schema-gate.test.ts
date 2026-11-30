import assert from "node:assert/strict";
import test from "node:test";
import { authSchemaSupport, readAuthSchemaSupport } from "./auth-schema-gate.ts";

test("two-factor stays off unless both the column and table exist", () => {
  assert.deepEqual(authSchemaSupport(null), { twoFactor: false, passkey: false });
  assert.deepEqual(authSchemaSupport({ two_factor_column: true, two_factor_table: false, passkey_table: false }), { twoFactor: false, passkey: false });
  assert.deepEqual(authSchemaSupport({ two_factor_column: true, two_factor_table: true, passkey_table: true }), { twoFactor: true, passkey: true });
});

test("a schema probe failure does not pretend the plugins are ready", async () => {
  assert.deepEqual(await readAuthSchemaSupport(async () => { throw new Error("relation does not exist"); }), { twoFactor: false, passkey: false });
});
