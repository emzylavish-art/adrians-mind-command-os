import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { clearInstructionCatalogCache, listInstructionMetadata } from "./skill-instructions.server.ts";

test("instruction catalog caches verified metadata and supports explicit invalidation", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mind-skill-catalog-"));
  const skillDir = path.join(root, "example-skill");
  await mkdir(skillDir);
  const file = path.join(skillDir, "SKILL.md");
  try {
    await writeFile(file, "---\nname: Example Skill\ndescription: Original description\n---\nOriginal body.", "utf8");
    clearInstructionCatalogCache();
    const first = await listInstructionMetadata(root);
    assert.equal(first.length, 1);
    assert.equal(first[0]?.description, "Original description");
    first[0]!.body = "caller mutation must not affect cached catalog";

    await writeFile(file, "---\nname: Example Skill\ndescription: Updated description\n---\nUpdated body.", "utf8");
    const cached = await listInstructionMetadata(root);
    assert.equal(cached[0]?.description, "Original description");
    assert.equal(cached[0]?.body, "---\nname: Example Skill\ndescription: Original description\n---\nOriginal body.");

    clearInstructionCatalogCache();
    const refreshed = await listInstructionMetadata(root);
    assert.equal(refreshed[0]?.description, "Updated description");
    assert.match(refreshed[0]?.body ?? "", /Updated body/);
  } finally {
    clearInstructionCatalogCache();
    await rm(root, { recursive: true, force: true });
  }
});
