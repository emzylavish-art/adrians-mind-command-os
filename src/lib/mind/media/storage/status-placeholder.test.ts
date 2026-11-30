import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { setStorageAccountsConfigPath } from "./config.ts";
import { storageStatusForOwner } from "./rotation.ts";

describe("storage status without an owner account file", () => {
  it("does not present placeholder emails as connected accounts", async () => {
    setStorageAccountsConfigPath(join(mkdtempSync(join(tmpdir(), "storage-missing-")), "missing.json"));
    const accounts = await storageStatusForOwner("owner");
    assert.ok(accounts.length > 0);
    assert.equal(accounts.every((account) => account.accountEmail === ""), true);
    assert.equal(accounts.every((account) => account.connected === false && account.enabled === false), true);
  });
});
