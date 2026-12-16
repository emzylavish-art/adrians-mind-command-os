import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../db.ts";
import { readAccountProfile, saveAccountProfile } from "./account-profile.server.ts";

test("account profile storage is private per owner and rejects stale revisions", async () => {
  const db = await PGlite.create();
  try {
    await db.exec(await readFile(new URL("../../../migrations/0041_account_profile.sql", import.meta.url), "utf8"));
    const sql = { query: async <T>(statement: string, values: unknown[]) => (await db.query<T>(statement, values)).rows } as Sql;
    assert.equal(await readAccountProfile(sql, "owner"), null);
    const profile = { name: "Ada", bio: "Private", shareBio: false, language: "en-US" };
    const created = await saveAccountProfile(sql, "owner", profile, null);
    assert.ok(created?.revision);
    assert.deepEqual(created?.profile, profile);
    assert.equal(await readAccountProfile(sql, "other"), null);
    assert.deepEqual(await readAccountProfile(sql, "owner"), created);
    assert.equal(await saveAccountProfile(sql, "owner", { ...profile, bio: "New" }, null), undefined);
    const updated = await saveAccountProfile(sql, "owner", { ...profile, bio: "Updated" }, created!.revision);
    assert.equal(updated?.profile.bio, "Updated");
    assert.notEqual(updated?.revision, created?.revision);
    assert.equal(await saveAccountProfile(sql, "owner", { ...profile, bio: "Stale" }, created!.revision), undefined);
    assert.equal((await readAccountProfile(sql, "owner"))?.profile.bio, "Updated");
  } finally { await db.close(); }
});
