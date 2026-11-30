import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { workspaceStatusNote } from "./workspace-note.ts";

describe("Intelligence workspace status", () => {
  it("does not call a successful empty list a listing failure when Git needs a computer", () => {
    assert.equal(
      workspaceStatusNote(
        { ok: true, files: [], truncated: false },
        { ok: false, error: "Connect your paired PC for this operation. The shared server has no isolated coding process for this account." },
      ),
      "Connect your paired PC for this operation. The shared server has no isolated coding process for this account.",
    );
  });

  it("keeps a real listing failure distinct and hides a server path", () => {
    assert.equal(
      workspaceStatusNote(
        { ok: false, error: "ENOENT: no such file or directory, mkdir '/var/task/.data/mind-build'" },
        { ok: false },
      ),
      "Build could not list the workspace. Discussion-only mode is still available.",
    );
  });
});
