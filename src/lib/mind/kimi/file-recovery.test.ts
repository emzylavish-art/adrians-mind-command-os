import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { restoreMissingWorkspaceFile } from "./file-recovery.ts";

test("browsing restores missing files without overwriting a write whose durability failed", t => {
  const root = mkdtempSync(join(tmpdir(), "build-recovery-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "current.txt"), "new local work");
  assert.equal(restoreMissingWorkspaceFile(root, "current.txt", "stale saved copy"), false);
  assert.equal(readFileSync(join(root, "current.txt"), "utf8"), "new local work");
  assert.equal(restoreMissingWorkspaceFile(root, "missing.txt", "saved copy"), true);
  assert.equal(readFileSync(join(root, "missing.txt"), "utf8"), "saved copy");
  assert.equal(restoreMissingWorkspaceFile(root, "../outside.txt", "no"), false);
});

test("recovery refuses linked ancestors and dangling links", t => {
  const root = mkdtempSync(join(tmpdir(), "build-recovery-"));
  const outside = mkdtempSync(join(tmpdir(), "build-outside-"));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); });
  symlinkSync(outside, join(root, "linked"), "dir");
  symlinkSync(join(outside, "absent"), join(root, "dangling"));
  assert.equal(restoreMissingWorkspaceFile(root, "linked/new.txt", "must not leave root"), false);
  assert.equal(restoreMissingWorkspaceFile(root, "dangling", "must not follow link"), false);
  assert.equal(existsSync(join(outside, "new.txt")), false);
  assert.equal(existsSync(join(outside, "absent")), false);
  mkdirSync(join(root, "inside"));
  symlinkSync(join(root, "inside"), join(root, "alias"), "dir");
  assert.equal(restoreMissingWorkspaceFile(root, "alias/new.txt", "ambiguous destination"), false);
  assert.equal(restoreMissingWorkspaceFile(root, ".env", "secret"), false);
  assert.equal(restoreMissingWorkspaceFile(root, ".git/config", "secret"), false);
  assert.equal(restoreMissingWorkspaceFile(root, "nested/new.txt", "saved"), true);
  assert.equal(readFileSync(join(root, "nested/new.txt"), "utf8"), "saved");
});
