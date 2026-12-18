import assert from "node:assert/strict";
import test from "node:test";
import { isInputSpeechProviderChoice, isSpeechProviderChoice, loadVoiceStages } from "./provider-selection.ts";

test("Local VPS is a Speak output only, never a transcription input", () => {
  assert.equal(isSpeechProviderChoice("local-vps"), true);
  assert.equal(isInputSpeechProviderChoice("local-vps"), false);
  const stages = loadVoiceStages({ getItem: () => JSON.stringify({ inputProvider: "local-vps", outputProvider: "local-vps" }) } as unknown as Storage);
  assert.equal(stages.inputProvider, "xai");
  assert.equal(stages.outputProvider, "local-vps");
});
