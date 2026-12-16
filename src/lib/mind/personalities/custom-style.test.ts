import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { DEFAULT_CUSTOM_STYLE, formatCustomStyle, parseCustomStyle, updateCustomStyle } from "./custom-style.ts";

describe("conversation custom style builder", () => {
  it("preserves legacy free-text custom instructions", () => {
    const parsed = parseCustomStyle("Be direct and analytical.");
    assert.equal(parsed.instructions, "Be direct and analytical.");
    assert.equal(parsed.name, DEFAULT_CUSTOM_STYLE.name);
  });

  it("round-trips structured fields into the conversation instruction string", () => {
    const source = formatCustomStyle({
      name: "Adrian Strategist", description: "Independent strategic partner",
      category: "intelligence", tone: "direct", responseDepth: "comprehensive",
      technicalLevel: "expert", keywords: "strategy, verification",
      instructions: "Challenge assumptions and cite evidence.",
    });
    const parsed = parseCustomStyle(source);
    assert.equal(parsed.name, "Adrian Strategist");
    assert.equal(parsed.category, "intelligence");
    assert.equal(parsed.responseDepth, "comprehensive");
    assert.equal(parsed.instructions, "Challenge assumptions and cite evidence.");
  });

  it("updates one field without dropping the rest and bounds persisted text", () => {
    const first = formatCustomStyle({ ...DEFAULT_CUSTOM_STYLE, instructions: "Be precise." });
    const next = updateCustomStyle(first, "tone", "technical");
    const parsed = parseCustomStyle(next);
    assert.equal(parsed.tone, "technical");
    assert.equal(parsed.instructions, "Be precise.");
    assert.ok(next.length <= 800);
  });

  it("strips control characters and bounds field lengths", () => {
    const next = updateCustomStyle("", "name", "A".repeat(200) + "\n\u0000");
    assert.ok(parseCustomStyle(next).name.length <= 48);
    assert.ok(!next.includes("\u0000"));
  });
});

it("mounts the structured custom style editor in the existing chat settings", () => {
  const chat = readFileSync(new URL("../../../components/mind/conversation-style-settings.tsx", import.meta.url), "utf8");
  assert.match(chat, /data-testid="custom-style-builder"/);
  assert.match(chat, /Preview custom style instructions/);
  assert.match(chat, /updateCustomStyle\(customPersonality/);
  assert.match(chat, /customPersonality\.length > 430/);
  assert.match(chat, /data-testid="legacy-custom-style"/);
});
