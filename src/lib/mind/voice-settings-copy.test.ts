import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

test("hosted Voice settings do not claim the Speak key is stored on this computer", () => {
  const source = readFileSync(new URL("../../components/mind/command-app.tsx", import.meta.url), "utf8");
  assert.equal(source.includes("Speak uses the voice key on this computer."), false);
  assert.equal(
    source.includes("Speak uses the voice key configured on the server, not a key stored in this browser. These choices stay in this browser."),
    true,
  );
});


test("Voice settings describe the configured local engine instead of claiming a fixed backend", () => {
  const source = readFileSync(new URL("../../components/mind/voice-provider-settings.tsx", import.meta.url), "utf8");
  assert.match(source, /Local speech service · configured engine/);
  assert.match(source, /engine is configured on the voice host/);
  assert.match(source, /CosyVoice3 and VoxCPM2 are optional local engines/);
  assert.doesNotMatch(source, /Local speech service · Qwen3-TTS with Kokoro fallback/);
});
