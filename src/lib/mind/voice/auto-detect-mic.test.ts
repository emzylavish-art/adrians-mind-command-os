import assert from "node:assert/strict";
import { test } from "node:test";
import {
  composeLiveInputValue,
  mergeSpeechResults,
  resolveMicErrorMessage,
  shouldAutoRestartRecognition,
} from "./auto-detect-mic.ts";

test("mergeSpeechResults deduplicates repeated and prefix-expanded Android Chrome final chunks", () => {
  const merged = mergeSpeechResults([
    { isFinal: true, 0: { transcript: "open the dashboard" } },
    { isFinal: true, 0: { transcript: "open the dashboard" } },
    { isFinal: true, 0: { transcript: "open the dashboard now" } },
    { isFinal: false, 0: { transcript: "please" } },
  ]);
  assert.equal(merged.finalText, "open the dashboard now");
  assert.equal(merged.interimText, "please");
  assert.equal(merged.combined, "open the dashboard now please");
});

test("mergeSpeechResults suppresses interim mirroring of the exact final text", () => {
  const merged = mergeSpeechResults([
    { isFinal: true, 0: { transcript: "Hello Adrien" } },
    { isFinal: false, 0: { transcript: "hello adrien" } },
  ]);
  assert.equal(merged.interimText, "");
  assert.equal(merged.combined, "Hello Adrien");
});

test("composeLiveInputValue preserves existing draft text with clean spacing", () => {
  assert.equal(composeLiveInputValue("", "hello"), "hello");
  assert.equal(composeLiveInputValue("Draft", "world"), "Draft world");
  assert.equal(composeLiveInputValue("Draft ", "world"), "Draft world");
  assert.equal(composeLiveInputValue("Draft", "   "), "Draft");
});

test("shouldAutoRestartRecognition restarts on mobile pauses but respects stop/halt/hidden/fatal errors", () => {
  assert.equal(
    shouldAutoRestartRecognition({ userStopped: false, halted: false, hidden: false, errorCode: null, restartCount: 0 }),
    true,
  );
  assert.equal(
    shouldAutoRestartRecognition({ userStopped: false, halted: false, hidden: false, errorCode: "no-speech", restartCount: 3 }),
    true,
  );
  assert.equal(
    shouldAutoRestartRecognition({ userStopped: true, halted: false, hidden: false, errorCode: null, restartCount: 0 }),
    false,
  );
  assert.equal(
    shouldAutoRestartRecognition({ userStopped: false, halted: true, hidden: false, errorCode: null, restartCount: 0 }),
    false,
  );
  assert.equal(
    shouldAutoRestartRecognition({ userStopped: false, halted: false, hidden: true, errorCode: null, restartCount: 0 }),
    false,
  );
  assert.equal(
    shouldAutoRestartRecognition({ userStopped: false, halted: false, hidden: false, errorCode: "not-allowed", restartCount: 0 }),
    false,
  );
  assert.equal(
    shouldAutoRestartRecognition({ userStopped: false, halted: false, hidden: false, errorCode: null, restartCount: 12 }),
    false,
  );
});

test("resolveMicErrorMessage returns clear user guidance for permission and hardware errors", () => {
  assert.match(resolveMicErrorMessage("not-allowed"), /permission is blocked/i);
  assert.match(resolveMicErrorMessage("audio-capture"), /No working microphone/i);
  assert.match(resolveMicErrorMessage("insecure-context"), /HTTPS/i);
  assert.match(resolveMicErrorMessage("NotReadableError"), /busy/i);
});
