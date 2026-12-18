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

describe("storage status with an env token and no owner account file", () => {
  it("does not report a fabricated placeholder address as a connected account", async () => {
    setStorageAccountsConfigPath(join(mkdtempSync(join(tmpdir(), "storage-env-")), "missing.json"));
    const accounts = await storageStatusForOwner("owner", { env: { MIND_GOOGLE_DRIVE_TOKEN: "tok-drive" } });
    const drive = accounts.find((account) => account.service === "google_drive")!;
    assert.equal(drive.connected, true);
    assert.equal(drive.accountEmail.endsWith("placeholder@example.com"), false);
    assert.match(drive.accountEmail, /env-token/);
    assert.equal(accounts.filter((account) => account.service !== "google_drive").every((account) => account.accountEmail === "" && account.connected === false), true);
  });
});
