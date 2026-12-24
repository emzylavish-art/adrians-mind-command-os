import assert from "node:assert/strict";
import { test } from "node:test";
import { applyBuildSave, buildBufferKey, buildDiff, buildDraftKey, buildResultHandoff, matchesBuildSave, normalizeBuildSelection, parseBuildDraft, serializeBuildDraft } from "./build-review.ts";
import { buildBranchName } from "./build-scope.ts";

test("Build save requires a matching receipt and preserves typing added while saving", () => {
  const reviewed = { workspace: "pc-a", cwd: "fixture", path: "notes.txt", saved: "old", draft: "submitted" };
  const result = { workspace: reviewed.workspace, cwd: reviewed.cwd, path: reviewed.path, before: "old", after: "submitted" };
  assert.equal(matchesBuildSave(reviewed, result), true);
  assert.equal(matchesBuildSave(reviewed, { ...result, after: undefined }), false);
  assert.equal(matchesBuildSave(reviewed, { ...result, before: "newer on disk" }), false);
  assert.equal(matchesBuildSave(reviewed, { ...result, workspace: "pc-b" }), false);
  const edited = { ...reviewed, draft: "submitted plus new typing" };
  assert.deepEqual(applyBuildSave(edited, reviewed), { ...edited, saved: "submitted" });
  const reopened = { ...edited, saved: "reopened from disk" };
  assert.equal(applyBuildSave(reopened, reviewed), reopened);
});

test("Build draft recovery preserves separate files and original save baselines per account", () => {
  const one = { workspace: "hosted", path: "one.ts", saved: "old", draft: "new" };
  const two = { workspace: "pc", cwd: "fixture", path: "two.ts", saved: "", draft: "unsaved" };
  const keys = [buildBufferKey(one, one.path), buildBufferKey(two, two.path)];
  const raw = serializeBuildDraft({ owner: "A", buffers: { [keys[0]]: one, [keys[1]]: two }, tabs: keys, selectedFile: keys[1], prompt: "Continue my work" });
  assert.deepEqual(parseBuildDraft(raw, "A")?.buffers, { [keys[0]]: one, [keys[1]]: two });
  assert.equal(parseBuildDraft(raw, "B"), null);
  assert.notEqual(buildDraftKey("A"), buildDraftKey("B"));
  assert.equal(parseBuildDraft(raw, "A")?.buffers[keys[0]].saved, "old");
});

test("Work recovers only the matching project's branch, task and execution choices", () => {
  const draft = { owner: "A", projectId: "project-a", buffers: {}, tabs: [], selectedFile: "", prompt: "Review the draft", branch: "feature/example", cwd: "/fixture", mode: "plan" as const };
  const raw = serializeBuildDraft(draft);
  assert.equal(parseBuildDraft(raw, "A", "project-a")?.branch, draft.branch);
  assert.equal(parseBuildDraft(raw, "A", "project-a")?.cwd, draft.cwd);
  assert.equal(parseBuildDraft(raw, "A", "project-a")?.mode, draft.mode);
  assert.equal(parseBuildDraft(raw, "A", "project-b"), null);
  assert.equal(parseBuildDraft(raw, "A"), null);
  assert.equal(parseBuildDraft(raw, "B", "project-a"), null);
  assert.notEqual(buildDraftKey("A", "project-a"), buildDraftKey("A", "project-b"));
  assert.equal(buildBranchName(draft.branch), true);
  for (const invalid of ["HEAD", "--force", "a//b", "a/.b", "a/..", "a.lock", "a\nnext"]) assert.equal(buildBranchName(invalid), false);
});

test("Build diff shows deletions, reordered and repeated lines, and long edits", () => {
  assert.match(buildDiff("a", "validate\npermission\nsave", "validate\nsave"), /- permission/);
  const moved = buildDiff("a", "one\ntwo\none", "one\none\ntwo");
  assert.match(moved, /- two/); assert.match(moved, /\+ two/);
  assert.match(buildDiff("a", "a\na\na", "a\na"), /- a/);
  assert.match(buildDiff("a", "old", Array.from({ length: 25 }, (_, i) => `line${i}`).join("\n")), /\+ line24/);
});

test("Build handoff preserves every change and trailing verification failure", () => {
  const result = buildResultHandoff([{ path: "a", before: "guard", after: "" }, { path: "b", before: "", after: "test" }], "x".repeat(20_000) + "\nTEST FAILED", "op1");
  assert.match(result, /verification remains pending/); assert.match(result, /--- a/); assert.match(result, /--- b/);
  assert.ok(result.endsWith("TEST FAILED")); assert.match(result, /Operation: op1/);
});

test("Build recovery keeps cursor selection and large unsaved drafts without another account inheriting them", () => {
  const file = { workspace: "hosted", path: "long.txt", saved: "", draft: "x".repeat(1_100_000), selection: { anchor: 30, head: 45 } };
  const key = buildBufferKey(file, file.path);
  const raw = serializeBuildDraft({ owner: "owner-A", buffers: { [key]: file }, tabs: [key], selectedFile: key, prompt: "" });
  assert.equal(parseBuildDraft(raw, "owner-A")?.buffers[key]?.draft.length, 1_100_000);
  assert.deepEqual(parseBuildDraft(raw, "owner-A")?.buffers[key]?.selection, { anchor: 30, head: 45 });
  assert.equal(parseBuildDraft(raw, "owner-B"), null);
  assert.deepEqual(normalizeBuildSelection({ anchor: -5, head: 50 }, 10), { anchor: 0, head: 10 });
});

test("rename and empty creation/deletion remain visible, and failed requests never become completed handoffs", () => {
  assert.match(buildDiff("new.ts", "same", "same", "old.ts"), /rename from old.ts\nrename to new.ts/);
  assert.match(buildDiff("new.ts", "before", "after", "old.ts"), /--- old.ts\n\+\+\+ new.ts/);
  assert.match(buildDiff("empty", "", "", undefined, { beforeExists: false }), /new file empty/);
  assert.match(buildDiff("empty", "", "", undefined, { afterExists: false }), /deleted file empty/);
  const handoff = buildResultHandoff([{ path: "partial", before: "old", after: "new" }], "observed output", "op-failed", { completed: false, error: "Process closed", outputComplete: false });
  assert.match(handoff, /did not complete/); assert.match(handoff, /Process closed/); assert.match(handoff, /output is incomplete/); assert.doesNotMatch(handoff, /request completed/);
});

test("handoffs do not invent a completed outcome when status is unavailable", () => {
  for (const outcome of [{}, { completed: undefined }]) {
    const text = buildResultHandoff([], "partial output", "op-unconfirmed", outcome);
    assert.match(text, /outcome is unconfirmed/); assert.doesNotMatch(text, /request completed|did not complete/);
    assert.match(text, /partial output/); assert.match(text, /op-unconfirmed/);
  }
  assert.match(buildResultHandoff([], "output", "op-done", { completed: true }), /request completed/);
});

test("handoff only reports output completeness when supplied", () => {
  assert.match(buildResultHandoff([], "text", "op"), /output \(completeness unconfirmed\)/);
  assert.match(buildResultHandoff([], "text", "op", { outputComplete: true }), /output reported complete by the runtime/);
  assert.match(buildResultHandoff([], "text", "op", { outputComplete: false }), /output is incomplete/);
});
