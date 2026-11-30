import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { listProviders, saveProvider, setBuildDirectory } from "./build-store.ts";

describe("hosted Build storage", () => {
  const original = mkdtempSync(join(tmpdir(), "mind-build-ok-"));
  afterEach(() => {
    setBuildDirectory(original);
    rmSync(original, { recursive: true, force: true });
  });

  it("lists nothing instead of throwing when the server directory cannot be created", () => {
    setBuildDirectory("/dev/null/mind-build");
    assert.deepEqual(listProviders("owner"), []);
  });

  it("does not save a provider into an unwritable directory", () => {
    setBuildDirectory("/dev/null/mind-build");
    assert.throws(
      () => saveProvider({ ownerId: "owner", model: "kimi" }),
      /Hosted Build storage is not writable/,
    );
  });
});
