import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { clearInstructionCatalogCache, instructionContext, listInstructionMetadata, reviewedInstructionPreferences, selectReviewedInstructions } from "./skill-instructions.server.ts";

test("reviewed skill assignments are account-approved, agent-scoped and revision-locked", () => {
  const catalog = [
    { id: "research", name: "Research", description: "Research procedure", body: "Use evidence and cite sources.", revision: "rev-1", origin: "repository:skills/research/SKILL.md", category: "instruction" as const },
    { id: "deploy", name: "Deploy", description: "Deployment procedure", body: "Never deploy without explicit approval.", revision: "rev-2", origin: "repository:skills/deploy/SKILL.md", category: "instruction" as const },
  ];
  const preferences = reviewedInstructionPreferences({
    research: { enabled: true, agents: ["chat"], reviewedRevision: "rev-1" },
    deploy: { enabled: false, agents: ["implementation"], reviewedRevision: "rev-2" },
  }, catalog, "2026-12-13T00:00:00.000Z");
  const selected = selectReviewedInstructions(preferences, catalog, "chat");
  assert.equal(selected.length, 1);
  assert.equal(selected[0]?.id, "research");
  assert.match(instructionContext(selected), /does not grant tools/);
  assert.throws(() => reviewedInstructionPreferences({
    research: { enabled: true, agents: ["chat"], reviewedRevision: "old-revision" },
  }, catalog), /changed/);
  assert.equal(selectReviewedInstructions(preferences, catalog, "implementation").length, 0, "disabled skills must not load for an agent");
});

test("reviewed skill assignments enforce the four-skill and 24k-character budget", () => {
  const catalog = Array.from({ length: 5 }, (_, index) => ({
    id: `skill-${index}`, name: `Skill ${index}`, description: "Budget test",
    body: "A".repeat(6_000), revision: `rev-${index}`,
    origin: `repository:skills/skill-${index}/SKILL.md`, category: "instruction" as const,
  }));
  const value = Object.fromEntries(catalog.map(entry => [entry.id, {
    enabled: true, agents: ["chat"], reviewedRevision: entry.revision,
  }]));
  const preferences = reviewedInstructionPreferences(value, catalog);
  assert.throws(() => selectReviewedInstructions(preferences, catalog, "chat"), /four skills or 24,000 characters/);
});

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
