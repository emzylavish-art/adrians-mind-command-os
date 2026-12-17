import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { showGlobalMicrophoneBanner } from "./occupancy.ts";

test("a muted live session does not claim the microphone is in use", () => {
  assert.equal(showGlobalMicrophoneBanner({ taskRecording: false, dictating: false, voiceListening: true, voiceMuted: true }), false);
  assert.equal(showGlobalMicrophoneBanner({ taskRecording: false, dictating: false, voiceListening: true, voiceMuted: false }), true);
  assert.equal(showGlobalMicrophoneBanner({ taskRecording: true, dictating: false, voiceListening: true, voiceMuted: true }), true);
  assert.equal(showGlobalMicrophoneBanner({ taskRecording: false, dictating: true, voiceListening: false, voiceMuted: true }), true);
});

test("account change stops Speak capture and the banner uses the muted predicate", () => {
  const source = readFileSync(new URL("../../../components/mind/command-app.tsx", import.meta.url), "utf8");
  const cleanup = source.slice(source.indexOf("function cleanupCommandSessionResources"), source.indexOf("function CommandSession"));
  assert.match(cleanup, /stopVoiceSession\(\)/);
  assert.match(cleanup, /sessionCallbacks\.current\.cancelDictation\(false\)/);
  assert.match(cleanup, /releaseTaskCapture\(resources\.taskStream\.current, resources\.taskRecorder\.current\)/);
  assert.match(source, /showGlobalMicrophoneBanner\(\{ taskRecording, dictating: dictation\.phase === "recording", voiceListening, voiceMuted \}\)/);
});
