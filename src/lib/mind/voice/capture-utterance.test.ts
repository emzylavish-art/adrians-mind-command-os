import assert from "node:assert/strict";
import test from "node:test";
import { captureSpeakUtterance } from "./capture-utterance.ts";
import { speakCanRetry } from "./speak-failures.ts";

test("a busy microphone is not labeled missing and can be retried", async () => {
  const busy = await captureSpeakUtterance({
    getUserMedia: async () => { throw Object.assign(new Error("busy"), { name: "NotReadableError" }); },
  });
  assert.equal(busy.ok, false);
  if (busy.ok || "canceled" in busy) return;
  assert.equal(busy.code, "mic_busy");
  assert.doesNotMatch(busy.message, /No microphone was found/);
  assert.equal(speakCanRetry(busy.message), true);
  const missing = await captureSpeakUtterance({
    getUserMedia: async () => { throw Object.assign(new Error("missing"), { name: "NotFoundError" }); },
  });
  assert.equal(missing.ok, false);
  if (!missing.ok && !("canceled" in missing)) assert.equal(speakCanRetry(missing.message), false);
});
