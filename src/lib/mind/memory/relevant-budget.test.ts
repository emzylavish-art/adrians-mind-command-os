import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { selectMemoryContext } from "./relevant.ts";

describe("selectMemoryContext evidence budget preservation", () => {
  it("reserves room for top relevant task evidence even when preferenceChars equals maxChars", () => {
    const items = [
      { id: "pref-1", text: "Always answer concisely. ".repeat(12), alwaysApply: true, authority: "owner-approved" as const },
      { id: "pref-2", text: "Prefer numbered lists. ".repeat(12), alwaysApply: true, authority: "owner-approved" as const },
      { id: "ev-1", text: "Supabase migration 0043_frontier_intelligence_index.sql tracks basenames in _migrations.", authority: "owner-approved" as const },
    ];
    const selected = selectMemoryContext(items, "migration 0043_frontier_intelligence_index.sql", {
      maxNotes: 8,
      maxChars: 360,
      preferenceChars: 360,
    });
    assert.ok(selected.receipt.includedIds.includes("ev-1"), "top relevant evidence must not be starved by always-apply preferences");
    assert.ok(selected.receipt.characters <= 360, "total selected characters must stay within maxChars");
    assert.ok(selected.receipt.evidenceCharacters > 0);
  });

  it("still uses full maxChars for preferences when no relevant evidence matches", () => {
    const items = [
      { id: "pref-1", text: "Preference A ".repeat(10), alwaysApply: true },
      { id: "pref-2", text: "Preference B ".repeat(10), alwaysApply: true },
    ];
    const selected = selectMemoryContext(items, "unrelated quantum zebra", {
      maxNotes: 4,
      maxChars: 320,
      preferenceChars: 320,
    });
    assert.deepEqual(selected.receipt.includedIds, ["pref-1", "pref-2"]);
    assert.equal(selected.receipt.evidenceCharacters, 0);
  });

  it("suppresses normalized duplicate notes so unique evidence keeps context budget", () => {
    const items = [
      { id: "ev-a", text: "Deploy gate requires apex-guard!", authority: "owner-approved" as const },
      { id: "ev-b", text: "deploy gate requires apex guard", authority: "unreviewed" as const },
      { id: "ev-c", text: "Unique note on apex-guard record coverage.", authority: "owner-approved" as const },
    ];
    const selected = selectMemoryContext(items, "apex-guard deploy gate", { maxNotes: 2, maxChars: 1000, deduplicate: true });
    assert.deepEqual(selected.receipt.includedIds, ["ev-a", "ev-c"]);
    assert.deepEqual(selected.receipt.excluded, [{ id: "ev-b", reason: "duplicate" }]);
    const preserved = selectMemoryContext(items, "apex-guard deploy gate", { maxNotes: 2, maxChars: 1000 });
    assert.deepEqual(preserved.receipt.includedIds, ["ev-a", "ev-c"]);
    assert.deepEqual(preserved.receipt.excluded, [{ id: "ev-b", reason: "evidence-budget" }]);
  });
});
