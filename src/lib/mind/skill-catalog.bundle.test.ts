import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BUNDLED_SKILLS } from "./skill-catalog.generated.ts";
import { listInstructionMetadata } from "./skill-instructions.server.ts";

describe("bundled skill catalog", () => {
  it("returns the repository catalog when the skills directory is absent", async () => {
    const catalog = await listInstructionMetadata("/missing/production/skills");
    assert.equal(catalog.length, BUNDLED_SKILLS.length);
    assert.ok(catalog.length > 0);
    assert.equal(catalog[0]?.revision, BUNDLED_SKILLS[0]?.revision);
  });
});
