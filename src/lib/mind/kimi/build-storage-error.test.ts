import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HOSTED_BUILD_STORAGE_ERROR, publicBuildReadError } from "./build-storage-error.ts";

describe("public Build storage errors", () => {
  it("hides the serverless path and reports that nothing was listed", () => {
    assert.equal(
      publicBuildReadError({ ok: false, error: "ENOENT: no such file or directory, mkdir '/var/task/.data/mind-build'" }),
      HOSTED_BUILD_STORAGE_ERROR,
    );
  });

  it("keeps a non-path failure unchanged", () => {
    assert.equal(publicBuildReadError({ ok: false, error: "Sign in is required." }), "Sign in is required.");
  });

  it("does not invent an error for a readable empty inventory", () => {
    assert.equal(publicBuildReadError({ ok: true, providers: [] }), null);
  });
});
