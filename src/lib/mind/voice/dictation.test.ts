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

  it("selects iOS-compatible MIME types and falls back to empty string when unsupported", async () => {
    const { preferredDictationMime } = await import("./dictation.ts");
    const previous = globalThis.MediaRecorder;
    try {
      const probe = (supported: string[]) => {
        globalThis.MediaRecorder = {
          isTypeSupported: (mime: string) => supported.includes(mime),
        } as unknown as typeof MediaRecorder;
      };
      probe(["audio/mp4;codecs=mp4a.40.2", "audio/mp4"]);
      assert.equal(preferredDictationMime(), "audio/mp4;codecs=mp4a.40.2");
      probe(["audio/mp4"]);
      assert.equal(preferredDictationMime(), "audio/mp4");
      probe(["audio/aac"]);
      assert.equal(preferredDictationMime(), "audio/aac");
      probe([]);
      assert.equal(preferredDictationMime(), "");
    } finally {
      globalThis.MediaRecorder = previous;
    }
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

describe("recorder track cleanup", () => {
  it("stops acquired tracks even when the recorder is already inactive", async () => {
    const { createDictationRecorder } = await import("./dictation.ts");
    const previous = globalThis.MediaRecorder;
    globalThis.MediaRecorder = class { state = "inactive"; ondataavailable = null; onstop = null; constructor() {} } as unknown as typeof MediaRecorder;
    const calls: string[] = []; const stream = { getTracks: () => [{ stop: () => calls.push("first") }, { stop: () => calls.push("second") }] } as unknown as MediaStream;
    try { const recorder = await createDictationRecorder({ getUserMedia: async () => stream, mimeType: "audio/webm" }); const result = await recorder.stop(); assert.equal(result.blob.size, 0); assert.deepEqual(calls, ["first", "second"]); }
    finally { globalThis.MediaRecorder = previous; }
  });

  it("attempts every track and rejects inactive stop when a track throws", async () => {
    const { createDictationRecorder } = await import("./dictation.ts");
    const previous = globalThis.MediaRecorder;
    globalThis.MediaRecorder = class { state = "inactive"; ondataavailable = null; onstop = null; constructor() {} } as unknown as typeof MediaRecorder;
    const calls: string[] = []; const stream = { getTracks: () => [{ stop: () => { calls.push("first"); throw Error("fixture"); } }, { stop: () => calls.push("second") }] } as unknown as MediaStream;
    try { const recorder = await createDictationRecorder({ getUserMedia: async () => stream, mimeType: "audio/webm" }); await assert.rejects(recorder.stop(), /shutdown could not be confirmed/); assert.deepEqual(calls, ["first", "second"]); calls.length = 0; assert.throws(() => recorder.cancel(), /shutdown could not be confirmed/); assert.deepEqual(calls, ["first", "second"]); }
    finally { globalThis.MediaRecorder = previous; }
  });

  it("attempts all tracks when stopping an active recorder throws", async () => {
    const { createDictationRecorder } = await import("./dictation.ts");
    const previous = globalThis.MediaRecorder;
    globalThis.MediaRecorder = class { state = "recording"; ondataavailable = null; onstop = null; constructor() {} stop() { throw Error("recorder stop failed"); } } as unknown as typeof MediaRecorder;
    const calls: string[] = []; const stream = { getTracks: () => [{ stop: () => calls.push("first") }, { stop: () => calls.push("second") }] } as unknown as MediaStream;
    try { const recorder = await createDictationRecorder({ getUserMedia: async () => stream, mimeType: "audio/webm" }); await assert.rejects(recorder.stop(), /recorder stop failed/); assert.deepEqual(calls, ["first", "second"]); }
    finally { globalThis.MediaRecorder = previous; }
  });

  it("rejects 0-byte and truncated audio blobs via isUsableAudioBlob", async () => {
    const { isUsableAudioBlob } = await import("./dictation.ts");
    assert.equal(isUsableAudioBlob(null), false);
    assert.equal(isUsableAudioBlob(new Blob([], { type: "audio/aac" })), false);
    assert.equal(isUsableAudioBlob(new Blob([new Uint8Array(12)], { type: "audio/aac" })), false);
    assert.equal(isUsableAudioBlob(new Blob([new Uint8Array(64)], { type: "audio/aac" })), true);
  });
});
