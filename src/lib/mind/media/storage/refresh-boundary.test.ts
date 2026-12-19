import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { setStorageConnectorDirectory, resolveStorageAccessToken, resolveStorageToken } from "./credentials.ts";

describe("storage OAuth refresh boundary", () => {
  it("only google_drive attempts the OAuth refresh path; dropbox and onedrive stay on local token resolution", () => {
    const source = readFileSync(new URL("./credentials.ts", import.meta.url), "utf8");
    const refreshCalls = source.match(/resolveOAuthAccessToken/g) ?? [];
    assert.equal(refreshCalls.length, 2, "one import plus one call to the shared token refresh");
    assert.match(source, /service === "google_drive"/);
    assert.match(source, /connector: "google_drive"/);
    assert.doesNotMatch(source, /connector: "dropbox"/);
    assert.doesNotMatch(source, /connector: "onedrive"/);
  });

  it("resolves an env token for every storage service without touching an OAuth store", async () => {
    const dir = mkdtempSync(join(tmpdir(), "storage-boundary-"));
    setStorageConnectorDirectory(join(dir, "connectors"));
    for (const [service, key] of [["google_drive", "MIND_GOOGLE_DRIVE_TOKEN"], ["dropbox", "MIND_DROPBOX_TOKEN"], ["onedrive", "MIND_ONEDRIVE_TOKEN"]] as const) {
      const resolved = await resolveStorageToken("owner-boundary", service, { [key]: "tok-" + service });
      assert.equal(resolved.ok, true);
      if (resolved.ok) {
        assert.equal(resolved.source, "env");
        assert.equal(resolved.accountLabel, "env-token");
      }
    }
  });

  it("explains an unreadable encrypted token instead of pretending the account is connected", async () => {
    const dir = mkdtempSync(join(tmpdir(), "storage-boundary-enc-"));
    const connectors = join(dir, "connectors");
    setStorageConnectorDirectory(connectors);
    const owner = "owner-boundary-enc";
    const hashDir = join(connectors, createHash("sha256").update(owner).digest("hex"));
    mkdirSync(hashDir, { recursive: true });
    for (const service of ["google_drive", "dropbox", "onedrive"] as const) {
      writeFileSync(join(hashDir, service + ".json"), JSON.stringify({
        connector: service, ownerId: owner, accessTokenEnc: "not-a-real-ciphertext", accountLabel: "x@example.com",
      }));
    }
    delete process.env.CONNECTOR_TOKEN_SECRET;
    for (const service of ["google_drive", "dropbox", "onedrive"] as const) {
      const resolved = await resolveStorageToken(owner, service, {});
      assert.equal(resolved.ok, false);
      if (!resolved.ok) assert.match(resolved.detail, /CONNECTOR_TOKEN_SECRET|reconnect|incomplete/i);
    }
    const direct = resolveStorageAccessToken(owner, "dropbox", {});
    assert.equal(direct.ok, false);
    if (!direct.ok) assert.equal(direct.reason, "encrypted_only");
  });
});

describe("storage placeholder sentinel", () => {
  it("recognises generated placeholder emails and never real addresses", async () => {
    const { isPlaceholderStorageEmail, defaultStorageAccountsFile, STORAGE_PLACEHOLDER_SUFFIX } = await import("./config.ts");
    const defaults = defaultStorageAccountsFile();
    assert.equal(defaults.accounts.every((account) => isPlaceholderStorageEmail(account.accountEmail)), true);
    assert.equal(defaults.accounts.find((account) => account.service === "google_drive")?.accountEmail, "google_drive-" + STORAGE_PLACEHOLDER_SUFFIX);
    assert.equal(isPlaceholderStorageEmail("owner@example.org"), false);
    assert.equal(isPlaceholderStorageEmail(""), false);
  });
});
