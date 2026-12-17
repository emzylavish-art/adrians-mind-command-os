import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { listProviders, saveProvider, setBuildDirectory } from "./build-store.ts";
import { HOSTED_BUILD_STORAGE_ERROR } from "./build-storage-error.ts";

describe("hosted Build storage", () => {
  const original = mkdtempSync(join(tmpdir(), "mind-build-ok-"));
  afterEach(() => {
    setBuildDirectory(original);
    rmSync(original, { recursive: true, force: true });
  });

  it("reports unreadable storage instead of an empty inventory", () => {
    setBuildDirectory("/dev/null/mind-build");
    assert.throws(() => listProviders("owner"), new RegExp(HOSTED_BUILD_STORAGE_ERROR));
  });

  it("does not save a provider into an unwritable directory", () => {
    setBuildDirectory("/dev/null/mind-build");
    assert.throws(
      () => saveProvider({ ownerId: "owner", model: "kimi" }),
      /Hosted Build storage is not writable/,
    );
  });

  it("returns empty lists for blank owners and rejects invalid provider base URLs", () => {
    assert.deepEqual(listProviders("   "), []);
    assert.throws(
      () => saveProvider({ ownerId: "   ", model: "kimi" }),
      /ownerId is required/,
    );
    assert.throws(
      () => saveProvider({ ownerId: "owner", model: "kimi", baseUrl: "https://user:pass@example.com/v1" }),
      /embedded credentials/,
    );
  });
});
