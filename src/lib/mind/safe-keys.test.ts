import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFile } from "node:fs/promises";
import { ownerKeyPresenceText, SAFE_KEY_CAPABILITIES, SAFE_KEY_STATUS } from "./safe-keys.ts";

describe("Safe Keys capability inventory", () => {
  it("lists exactly the six separately scoped capabilities, not providers", () => {
    assert.deepEqual(SAFE_KEY_CAPABILITIES.map(({ id }) => id), ["voice", "chat", "image", "video", "code", "gpt"]);
    assert.equal(new Set(SAFE_KEY_CAPABILITIES.map(({ id }) => id)).size, 6);
    assert.equal(SAFE_KEY_CAPABILITIES.some(({ id }) => ["grok", "openai", "anthropic", "gemini", "openrouter", "notion"].includes(id)), false);
  });
  it("reports unavailable rather than configured while secure status is unverified", () => {
    assert.match(SAFE_KEY_STATUS, /not connected/i);
    assert.match(SAFE_KEY_STATUS, /configuration unavailable/i);
    assert.doesNotMatch(SAFE_KEY_STATUS, /configured/i);
  });
  it("allows copy controls but does not embed a literal key or secret input", async () => {
    const panel = await readFile(new URL("../../components/mind/safe-keys-panel.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(panel, /<input|<textarea|type=["']password/i);
    assert.doesNotMatch(panel, /xai-/);
    assert.match(panel, /SAFE_KEY_CAPABILITIES/);
    assert.match(panel, /safeKeyStatus\(capability.id/);
    assert.match(panel, /ownerKeyPresenceText\(slot, modulePresent\)/);
    assert.match(panel, /Account model providers/);
    assert.match(panel, /onCopy/);
  });
  it("does not call a missing dedicated media key a total generation failure when the module key is present", () => {
    assert.equal(ownerKeyPresenceText({ id: "image", present: false }, true), "Dedicated key missing. Image generation uses the module key.");
    assert.equal(ownerKeyPresenceText({ id: "video", present: false }, true), "Dedicated key missing. Video generation uses the module key.");
    assert.equal(ownerKeyPresenceText({ id: "image", present: false }, false), "Missing");
    assert.equal(ownerKeyPresenceText({ id: "image", present: true }, false), "Configured");
    assert.equal(ownerKeyPresenceText({ id: "management", present: false }, true), "Missing");
  });
});
