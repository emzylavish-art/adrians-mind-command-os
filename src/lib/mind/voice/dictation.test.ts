import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { appendDictationText } from "./dictation.ts";

describe("dictation helpers", () => {
  it("appends transcript into the composer without wiping existing draft", () => {
    assert.equal(appendDictationText("", "hello"), "hello");
    assert.equal(appendDictationText("Hi", "there"), "Hi there");
    assert.equal(appendDictationText("Hi ", "there"), "Hi there");
    assert.equal(appendDictationText("  ", "x"), "x");
  });
});

describe("recorder setup cleanup", () => {
  it("stops every acquired track when both MediaRecorder constructors fail", async () => {
    const { createDictationRecorder } = await import("./dictation.ts");
    const previous = globalThis.MediaRecorder;
    let constructors = 0;
    globalThis.MediaRecorder = class { constructor() { constructors++; throw new Error("fixture constructor"); } } as unknown as typeof MediaRecorder;
    const calls: string[] = [];
    const stream = { getTracks: () => [{ stop: () => calls.push("first") }, { stop: () => calls.push("second") }] } as unknown as MediaStream;
    try {
      await assert.rejects(createDictationRecorder({ getUserMedia: async () => stream, mimeType: "audio/webm" }), /fixture constructor/);
      assert.equal(constructors, 2); assert.deepEqual(calls, ["first", "second"]);
    } finally { globalThis.MediaRecorder = previous; }
  });

  it("retains a retryable stream when a track fails, while still trying the other tracks", async () => {
    const { createDictationRecorder, DictationSetupError } = await import("./dictation.ts");
    const previous = globalThis.MediaRecorder;
    globalThis.MediaRecorder = class { constructor() { throw new Error("fixture constructor"); } } as unknown as typeof MediaRecorder;
    const calls: string[] = []; let fail = true;
    const stream = { getTracks: () => [{ stop: () => { calls.push("first"); if (fail) throw new Error("fixture track"); } }, { stop: () => calls.push("second") }] } as unknown as MediaStream;
    try {
      let failure: unknown;
      try { await createDictationRecorder({ getUserMedia: async () => stream, mimeType: "audio/webm" }); } catch (error) { failure = error; }
      assert.ok(failure instanceof DictationSetupError); assert.equal(failure.cleanupRecorder.stream, stream);
      assert.deepEqual(calls, ["first", "second"]); assert.throws(() => failure.cleanupRecorder.cancel(), /shutdown could not be confirmed/);
      fail = false; failure.cleanupRecorder.cancel(); assert.deepEqual(calls, ["first", "second", "first", "second", "first", "second"]);
    } finally { globalThis.MediaRecorder = previous; }
  });

  it("cleans acquired tracks when MIME detection fails before recorder construction", async () => {
    const { createDictationRecorder } = await import("./dictation.ts");
    const previous = globalThis.MediaRecorder;
    globalThis.MediaRecorder = class { static isTypeSupported() { throw new Error("fixture MIME"); } } as unknown as typeof MediaRecorder;
    const calls: string[] = [];
    const stream = { getTracks: () => [{ stop: () => calls.push("stopped") }] } as unknown as MediaStream;
    try { await assert.rejects(createDictationRecorder({ getUserMedia: async () => stream }), /fixture MIME/); assert.deepEqual(calls, ["stopped"]); }
    finally { globalThis.MediaRecorder = previous; }
  });
});
