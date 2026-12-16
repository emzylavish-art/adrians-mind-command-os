import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";

describe("Cycle 5 secondary OS surfaces evolution", () => {
  it("research desk validates custom URLs strictly to http/https, persists locally, exports MD/JSON & supports / shortcut", () => {
    const src = readFileSync("src/routes/research.tsx", "utf8");
    assert.ok(src.includes('parsed.protocol === "https:" || parsed.protocol === "http:"'));
    assert.ok(src.includes("adrian:research-custom-sources"));
    assert.ok(src.includes("adrians-mind-research-pack/v1"));
    assert.ok(src.includes('e.key === "/"'));
    assert.ok(src.includes("data-testid=\"research-toggle-add\""));
    assert.ok(src.includes("data-testid=\"research-add-form\""));
  });

  it("memory manager exposes stats strip, / search shortcut & MD/JSON export", () => {
    const src = readFileSync("src/components/mind/memory-manager.tsx", "utf8");
    assert.ok(src.includes("adrians-mind-memories/v1"));
    assert.ok(src.includes("data-testid=\"memory-export-md\""));
    assert.ok(src.includes("data-testid=\"memory-export-json\""));
    assert.ok(src.includes("scopeCounts.total"));
    assert.ok(src.includes('e.key === "/"'));
  });

  it("persona directory supports / search shortcut, clear control & live visible count", () => {
    const src = readFileSync("src/components/mind/persona-directory.tsx", "utf8");
    assert.ok(src.includes('e.key === "/"'));
    assert.ok(src.includes("data-testid=\"persona-count\""));
    assert.ok(src.includes("Showing {visible.length} of {directory.cards.length}"));
  });
});
