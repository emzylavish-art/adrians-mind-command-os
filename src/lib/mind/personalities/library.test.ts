import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { customStyleInstructions, deleteCustomStyle, normalizeStyleLibrary, readStyleLibrary, rememberStyle, saveCustomStyle, toggleStyleFavorite, writeStyleLibrary, type SavedCustomStyle } from "./library.ts";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem(key: string) { return values.get(key) ?? null; },
    setItem(key: string, value: string) { values.set(key, value); },
  };
}

const custom: SavedCustomStyle = {
  id: "custom-one", name: "Master Strategist", description: "Long-range planning.",
  category: "Custom", personalityInstructions: "Think in systems and make trade-offs explicit.",
  behaviourInstructions: "Present options, risks and a decision.", tone: "direct",
  responseDepth: "comprehensive", technicalLevel: "expert", keywords: ["strategy", "planning"],
  version: 1, createdAt: "2026-12-14T00:00:00.000Z", updatedAt: "2026-12-14T00:00:00.000Z",
};

describe("persistent conversation style library", () => {
  it("normalizes malformed and oversized library data", () => {
    const value = normalizeStyleLibrary({ favorites: ["assistant", "assistant", "unknown", 4], recent: "bad", customStyles: [custom, null, custom], customCategories: ["Custom", "Custom"] });
    assert.deepEqual(value.favorites, ["assistant"]);
    assert.deepEqual(value.recent, []);
    assert.equal(value.customStyles.length, 1);
    assert.deepEqual(value.customCategories, ["Custom"]);
  });

  it("persists owner-scoped preferences through the existing storage adapter", () => {
    const storage = memoryStorage();
    assert.equal(writeStyleLibrary(storage, { favorites: ["assistant"], recent: ["uncensored"], customStyles: [custom], customCategories: ["Custom"] }), true);
    const restored = readStyleLibrary(storage);
    assert.deepEqual(restored.favorites, ["assistant"]);
    assert.deepEqual(restored.recent, ["uncensored"]);
    assert.equal(restored.customStyles[0]?.name, "Master Strategist");
  });

  it("tracks favourites and recent styles without duplicates", () => {
    let state = normalizeStyleLibrary({});
    state = toggleStyleFavorite(state, "uncensored");
    state = toggleStyleFavorite(state, "uncensored");
    assert.deepEqual(state.favorites, []);
    state = rememberStyle(state, "uncensored");
    state = rememberStyle(state, "evil-ai");
    state = rememberStyle(state, "uncensored");
    assert.deepEqual(state.recent, ["uncensored", "evil-ai"]);
  });

  it("creates, updates and deletes custom styles without deleting conversation data", () => {
    let state = saveCustomStyle(normalizeStyleLibrary({}), custom);
    assert.equal(state.customStyles[0]?.version, 1);
    state = saveCustomStyle(state, { ...custom, description: "Updated." });
    assert.equal(state.customStyles[0]?.version, 2);
    assert.equal(state.customStyles[0]?.description, "Updated.");
    state = toggleStyleFavorite(state, custom.id);
    state = rememberStyle(state, custom.id);
    state = deleteCustomStyle(state, custom.id);
    assert.equal(state.customStyles.length, 0);
    assert.deepEqual(state.favorites, []);
    assert.deepEqual(state.recent, []);
  });

  it("composes custom style personality, behaviour and depth", () => {
    const instructions = customStyleInstructions(custom);
    assert.match(instructions, /Think in systems/);
    assert.match(instructions, /Present options/);
    assert.match(instructions, /Response depth: comprehensive/);
    assert.ok(instructions.length <= 800, "Applied custom instructions must fit the per-conversation 800-character contract.");
  });
});
