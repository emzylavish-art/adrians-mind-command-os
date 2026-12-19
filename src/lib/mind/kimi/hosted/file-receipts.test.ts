import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileRevision } from "../file-revision.ts";
import { codingFileRequest, readCodingFileSnapshot } from "./file-receipts.ts";
import type { KimiFileWriteIntent, KimiFileWriteResult } from "../persist.ts";

function committed(path: string, content: string, intent: KimiFileWriteIntent, generation = 1): KimiFileWriteResult {
  const digest = createHash("sha256").update(content, "utf8").digest("hex");
  return {
    status: "committed", current: true,
    receipt: { operationId: intent.operationId, path, contentSha256: digest, expectedRevision: intent.expectedRevision, resultRevision: fileRevision(content), generation },
  };
}

function replayed(path: string, content: string, intent: KimiFileWriteIntent, generation: number, current: boolean, expectedRevision = intent.expectedRevision): KimiFileWriteResult {
  const digest = createHash("sha256").update(content, "utf8").digest("hex");
  return {
    status: "replayed", current,
    receipt: { operationId: intent.operationId, path, contentSha256: digest, expectedRevision, resultRevision: fileRevision(content), generation },
  };
}

test("missing and existing-empty files have different coding read outcomes", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "coding-file-")); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "empty"), "");
  const read = (path: string) => codingFileRequest({
    cwd, ownerId: "fixture", operationId: `read:${path}`, allowWrite: false,
    method: "fs/read_text_file", params: { path }, persist: async () => ({ status: "rejected", error: "unused" }),
  });
  assert.equal((await read("missing")).ok, false);
  assert.deepEqual((await read("empty")).result, { content: "", exists: true, truncated: false, totalLines: 1, startLine: 0, returnedCharacters: 0, selectedCharacters: 0 });
});

test("file review preserves complete bounded content and excerpts expose a usable continuation", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "coding-review-")); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "large.txt"), "x".repeat(30_000) + "IMPORTANT END");
  const snapshot = readCodingFileSnapshot(cwd, "large.txt"); assert.ok(snapshot.ok && snapshot.content.endsWith("IMPORTANT END"));
  const input = { cwd, ownerId: "fixture", operationId: "read-large", allowWrite: false, method: "fs/read_text_file" as const, persist: async () => ({ status: "rejected" as const, error: "unused" }) };
  const first = await codingFileRequest({ ...input, params: { path: "large.txt" } });
  assert.equal(first.result?.truncated, true);
  const next = await codingFileRequest({ ...input, params: { path: "large.txt", ...first.result?.continuation as Record<string, unknown> } });
  assert.ok(String(next.result?.content).endsWith("IMPORTANT END"));
  assert.equal(readCodingFileSnapshot(cwd, "missing").ok, true);
});

test("workspace links do not grant read or write access to a different destination", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "coding-owned-")); const outside = mkdtempSync(join(tmpdir(), "coding-other-"));
  t.after(() => { rmSync(cwd, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); });
  writeFileSync(join(outside, "file.txt"), "Other workspace"); symlinkSync(outside, join(cwd, "linked"), "dir");
  let persisted = false;
  const write = await codingFileRequest({
    cwd, ownerId: "fixture", operationId: "symlink-write", allowWrite: true, method: "fs/write_text_file",
    params: { path: "linked/file.txt", content: "wrong destination" },
    persist: async () => { persisted = true; return { status: "committed", current: true, receipt: { operationId: "symlink-write", path: "linked/file.txt", contentSha256: "0".repeat(64), expectedRevision: null, resultRevision: "0".repeat(64), generation: 1 } }; },
  });
  assert.equal(write.receipt.status, "denied"); assert.equal(persisted, false); assert.equal(readFileSync(join(outside, "file.txt"), "utf8"), "Other workspace");
  assert.equal(readCodingFileSnapshot(cwd, "linked/file.txt").ok, false);
});

test("durable commit precedes local materialization; unknown persistence never writes local bytes", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "coding-write-")); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const input = {
    cwd, ownerId: "fixture", operationId: "op-write-1", allowWrite: true,
    method: "fs/write_text_file" as const, params: { path: "file", content: "new content" },
  };
  const unknown = await codingFileRequest({ ...input, persist: async () => ({ status: "unknown", error: "acknowledgement lost" }) });
  assert.equal(unknown.ok, false); assert.equal(unknown.receipt.status, "unknown");
  assert.equal(readCodingFileSnapshot(cwd, "file").ok && readCodingFileSnapshot(cwd, "file").exists, false);

  const saved = await codingFileRequest({ ...input, persist: async (_owner, path, content, intent) => committed(path, content, intent) });
  assert.equal(saved.ok, true); assert.equal(saved.receipt.durable, true); assert.equal(saved.receipt.generation, 1);
  assert.equal(readFileSync(join(cwd, "file"), "utf8"), "new content");
  assert.deepEqual(saved.change, { path: "file", before: "", after: "new content", beforeExists: false });
  const replay = await codingFileRequest({ ...input, persist: async (_owner, path, content, intent) => replayed(path, content, intent, 1, true) });
  assert.equal(replay.ok, true);
  assert.equal(replay.receipt.status, "replayed");
  assert.equal(replay.receipt.localMaterialized, true);
  assert.equal(replay.change, undefined, "a successful no-op replay does not invent a new file change");
  assert.equal(readFileSync(join(cwd, "file"), "utf8"), "new content");
});

test("a replayed historical receipt never overwrites newer local or durable bytes", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "coding-replay-")); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "file"), "original");
  const write = (operationId: string, content: string, persist: (owner: string, path: string, content: string, intent: KimiFileWriteIntent) => Promise<KimiFileWriteResult>) =>
    codingFileRequest({ cwd, ownerId: "fixture", operationId, allowWrite: true, method: "fs/write_text_file", params: { path: "file", content }, persist });
  const first = await write("op-A", "A", async (_owner, path, content, intent) => committed(path, content, intent, 1));
  assert.equal(first.ok, true);
  const second = await write("op-B", "B", async (_owner, path, content, intent) => committed(path, content, intent, 2));
  assert.equal(second.ok, true);
  const replay = await write("op-A", "A", async (_owner, path, content, intent) => replayed(path, content, intent, 1, false));
  assert.equal(replay.ok, false);
  assert.equal(replay.receipt.status, "replayed");
  assert.equal(replay.receipt.generation, 1);
  assert.equal(readFileSync(join(cwd, "file"), "utf8"), "B");
});

test("replaying a current historical receipt cannot overwrite newer unpersisted local bytes", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "coding-local-replay-")); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "file"), "original");
  const operationId = "op-original";
  const first = await codingFileRequest({
    cwd, ownerId: "fixture", operationId, allowWrite: true, method: "fs/write_text_file",
    params: { path: "file", content: "A" },
    persist: async (_owner, path, content, intent) => committed(path, content, intent, 1),
  });
  assert.equal(first.ok, true);
  writeFileSync(join(cwd, "file"), "newer local bytes");
  const replay = await codingFileRequest({
    cwd, ownerId: "fixture", operationId, allowWrite: true, method: "fs/write_text_file",
    params: { path: "file", content: "A" },
    persist: async (_owner, path, content, intent) => replayed(path, content, intent, 1, true, fileRevision("original")),
  });
  assert.equal(replay.ok, false);
  assert.equal(replay.receipt.status, "replayed");
  assert.equal(readFileSync(join(cwd, "file"), "utf8"), "newer local bytes");
});
