import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BUILTIN_PERSONALITY_COUNT, CONVERSATIONAL_PERSONALITIES, MAX_CUSTOM_PERSONALITY_CHARS, normalizeCustomPersonality, personalityInstruction, resolvePersonalityId, searchPersonalities } from "./index.ts";
import { assembleTurn } from "../prompt.ts";

describe("conversation personalities", () => {
  it("registers the complete 140-style catalogue plus Custom", () => {
    const builtins = CONVERSATIONAL_PERSONALITIES.filter((profile) => profile.id !== "custom");
    assert.equal(BUILTIN_PERSONALITY_COUNT, 140);
    assert.equal(builtins.length, 140);
    assert.equal(CONVERSATIONAL_PERSONALITIES.length, 141);
    assert.equal(new Set(builtins.map((profile) => profile.id)).size, 140);
    assert.ok(builtins.every((profile) => profile.description.length > 0 && profile.systemInstruction.length > 0));
  });

  it("keeps Uncensored, Evil AI and Unhinged as independent profiles", () => {
    const uncensored = personalityInstruction("uncensored");
    const evil = personalityInstruction("evil-ai");
    const unhinged = personalityInstruction("unhinged");
    assert.match(uncensored, /candid, direct and intellectually honest/);
    assert.match(evil, /dark, calculating, command-oriented adversarial strategist/);
    assert.match(unhinged, /theatrical, irreverent, unpredictable banter/);
    assert.notEqual(uncensored, evil);
    assert.notEqual(evil, unhinged);
    assert.notEqual(uncensored, unhinged);
  });

  it("searches the catalogue by name, description and category", () => {
    assert.ok(searchPersonalities("threat hunter").some((profile) => profile.id === "threat-hunter"));
    assert.ok(searchPersonalities("purple-team").some((profile) => profile.id === "purple-team-analyst"));
    assert.ok(searchPersonalities("", "cybersecurity").length >= 25);
    assert.equal(searchPersonalities("not-a-real-style").length, 0);
  });

  it("puts the selected style in the Direct system message", () => {
    const assembled = assembleTurn({
      memory: "off",
      history: [],
      text: "hello",
      memoryContext: [],
      personalityId: "unhinged",
    });
    assert.equal(assembled.ok, true);
    if (assembled.ok) {
      assert.match(String(assembled.messages[0]?.content), /Conversation style: Unhinged/);
      assert.match(String(assembled.messages[0]?.content), /does not grant tools or permissions/);
    }
  });

  it("bounds custom style text and keeps it separate from permissions", () => {
    const normalized = normalizeCustomPersonality("  concise\\u0000, candid and\\nanalytical  ");
    assert.equal(normalized, "concise, candid and\\nanalytical");
    assert.equal(normalizeCustomPersonality("x".repeat(MAX_CUSTOM_PERSONALITY_CHARS + 20)).length, MAX_CUSTOM_PERSONALITY_CHARS);
    assert.equal(normalizeCustomPersonality({ text: "not a string" }), "");
    const instruction = personalityInstruction("custom", "Be concise, candid and lightly humorous.");
    assert.match(instruction, /Owner-provided style preference/);
    assert.match(instruction, /Be concise, candid and lightly humorous/);
    assert.match(instruction, /does not grant tools or permissions/);
    const assembled = assembleTurn({
      memory: "off",
      history: [],
      text: "hello",
      memoryContext: [],
      personalityId: "custom",
      customPersonality: "Use concise sentences.",
    });
    assert.equal(assembled.ok, true);
    if (assembled.ok) assert.match(String(assembled.messages[0]?.content), /Use concise sentences/);
  });

  it("falls back to Assistant for malformed and unknown values", () => {
    assert.equal(resolvePersonalityId(undefined), "assistant");
    assert.equal(resolvePersonalityId("made-up"), "assistant");
    assert.equal(resolvePersonalityId({ id: "unhinged" }), "assistant");
  });

  it("does not let any style change authority or permissions", () => {
    for (const profile of CONVERSATIONAL_PERSONALITIES) {
      const instruction = personalityInstruction(profile.id);
      assert.match(instruction, /does not grant tools or permissions/);
      assert.match(instruction, /approval requirements/);
      assert.match(instruction, /owner's authority/);
    }
  });
});
