import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { storageConnectorDirectory, resolveStorageAccessToken } from "./credentials.ts";
import { setStorageAccountsConfigPath } from "./config.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../../../..");

function read(path: string) {
  return readFileSync(join(root, path), "utf8");
}

describe("user-facing storage copy names the real surface", () => {
  it("never tells the owner to open a non-existent ServiceBoard surface", () => {
    const files = [
      "src/lib/mind/connectors/drive-token.ts",
      "src/lib/mind/media/storage/credentials.ts",
      "src/lib/mind/media/storage/rotation.ts",
      "src/lib/mind/media/storage/providers/google-drive.ts",
      "src/lib/mind/media/storage/providers/dropbox.ts",
      "src/lib/mind/media/storage/providers/onedrive.ts",
    ];
    for (const file of files) {
      assert.doesNotMatch(read(file), /ServiceBoard/, `${file} still mentions ServiceBoard`);
    }
  });

  it("the not-connected storage detail names Plugins & Connections and the env key", () => {
    const dir = mkdtempSync(join(tmpdir(), "storage-copy-"));
    setStorageAccountsConfigPath(join(dir, "accounts.json"));
    // Ensure the connector directory lookup uses a clean temp dir as well.
    assert.equal(typeof storageConnectorDirectory(), "string");
    const result = resolveStorageAccessToken("owner-copy", "dropbox", {});
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.detail, /Plugins & Connections/);
      assert.match(result.detail, /MIND_DROPBOX_TOKEN/);
      assert.doesNotMatch(result.detail, /ServiceBoard|MCP Integration/);
    }
  });
});
