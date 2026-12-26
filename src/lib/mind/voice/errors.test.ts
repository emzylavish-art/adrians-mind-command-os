import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MAX_VOICE_ERROR_CHARS,
  VOICE_MIC_DENIED,
  VOICE_MIC_MISSING,
  VOICE_SIGN_IN_REQUIRED,
  VOICE_START_FAILED,
  formatMicCaptureError,
  formatVoiceClientError,
  shouldPersistVoiceMode,
} from "./errors.ts";
import { readStoredVoiceMode, writeStoredVoiceMode, type VoiceRoutingMode } from "./mode.ts";

describe("formatVoiceClientError", () => {
  it("surfaces Unauthorized as a visible sign-in message", () => {
    assert.equal(formatVoiceClientError(new Error("Unauthorized")), VOICE_SIGN_IN_REQUIRED);
    assert.equal(formatVoiceClientError({ ok: false, error: "Unauthorized" }), VOICE_SIGN_IN_REQUIRED);
    assert.equal(formatVoiceClientError({ ok: false, error: "unauthorized: expired" }), VOICE_SIGN_IN_REQUIRED);
  });

  it("never returns an empty string", () => {
    assert.equal(formatVoiceClientError(null), VOICE_START_FAILED);
    assert.equal(formatVoiceClientError(""), VOICE_START_FAILED);
    assert.equal(formatVoiceClientError({ ok: false, error: "\u0000\u202e" }), VOICE_START_FAILED);
    assert.equal(formatVoiceClientError({ ok: false, error: { nested: true } }), VOICE_START_FAILED);
    assert.equal(formatVoiceClientError(new Error("cable unplugged")), "cable unplugged");
  });

  it("maps mic permission and missing-device errors across Error and plain DOMException-like objects", () => {
    assert.equal(formatMicCaptureError({ name: "NotAllowedError", message: "Permission denied" }), VOICE_MIC_DENIED);
    assert.equal(formatMicCaptureError({ name: "NotFoundError", message: "Requested device not found" }), VOICE_MIC_MISSING);
    assert.equal(formatMicCaptureError({ message: "Permission denied by user" }), VOICE_MIC_DENIED);
    assert.equal(formatVoiceClientError({ name: "NotAllowedError" }), VOICE_MIC_DENIED);
    assert.equal(formatVoiceClientError({ ok: false, error: "Permission denied" }), VOICE_MIC_DENIED);
    assert.equal(formatVoiceClientError(Object.assign(new Error("Permission denied"), { name: "NotAllowedError" })), VOICE_MIC_DENIED);
  });

  it("strips control and BiDi characters from user-visible error messages", () => {
    assert.equal(formatVoiceClientError(new Error("bad\u0007\u202e state")), "bad state");
  });

  it("handles throwing getters, control-wrapped error names, oversized errors, and strict hydrate flag (cycle 667)", () => {
    const hostile = {};
    Object.defineProperty(hostile, "ok", { get() { throw new Error("boom"); } });
    Object.defineProperty(hostile, "name", { get() { throw new Error("boom"); } });
    Object.defineProperty(hostile, "message", { get() { throw new Error("boom"); } });
    assert.equal(formatMicCaptureError(hostile), null);
    assert.equal(formatVoiceClientError(hostile), VOICE_START_FAILED);

    assert.equal(formatMicCaptureError({ name: "\u202eNotAllowedError\u0000" }), VOICE_MIC_DENIED);

    const huge = "e".repeat(MAX_VOICE_ERROR_CHARS - 1) + "😀overflow";
    const formatted = formatVoiceClientError(new Error(huge));
    assert.equal(formatted.length, MAX_VOICE_ERROR_CHARS - 1);

    assert.equal(shouldPersistVoiceMode("true" as unknown as boolean), false);
    assert.equal(shouldPersistVoiceMode(true), true);
  });
  it("single-reads flipping message getters and bounds oversized raw error scanning (cycle 701)", () => {
    let messageReads = 0;
    const flipping: Record<string, unknown> = {};
    Object.defineProperty(flipping, "message", {
      get() {
        messageReads += 1;
        return messageReads === 1 ? "socket timeout" : "Permission denied";
      },
    });
    assert.equal(formatVoiceClientError(flipping), "socket timeout");
    assert.equal(messageReads, 1);

    const padded = "x".repeat(5_000) + " permission denied";
    const formatted = formatVoiceClientError(new Error(padded));
    assert.equal(formatted.length, MAX_VOICE_ERROR_CHARS);
    assert.equal(formatted, "x".repeat(MAX_VOICE_ERROR_CHARS));
  });
});

describe("voice mode persistence hydrate gate", () => {
  it("does not let the SSR default overwrite a stored Orchestrator choice before hydrate", () => {
    const store = new Map<string, string>([["amcos.voice.mode.v1", "orchestrator"]]);
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };

    let voiceMode: VoiceRoutingMode = "direct";
    let hydrated = false;
    if (shouldPersistVoiceMode(hydrated)) writeStoredVoiceMode(voiceMode, storage);
    assert.equal(store.get("amcos.voice.mode.v1"), "orchestrator");

    voiceMode = readStoredVoiceMode(storage);
    hydrated = true;
    assert.equal(voiceMode, "orchestrator");
    if (shouldPersistVoiceMode(hydrated)) writeStoredVoiceMode(voiceMode, storage);
    assert.equal(store.get("amcos.voice.mode.v1"), "orchestrator");

    voiceMode = "direct";
    if (shouldPersistVoiceMode(hydrated)) writeStoredVoiceMode(voiceMode, storage);
    assert.equal(readStoredVoiceMode(storage), "direct");
  });

  it("rewrites a corrupted localStorage mode to direct", () => {
    const store = new Map<string, string>([["amcos.voice.mode.v1", "%%%garbage%%%"]]);
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };
    assert.equal(readStoredVoiceMode(storage), "direct");
    assert.equal(store.get("amcos.voice.mode.v1"), "direct");
  });

  it("ignores array inputs with attached error properties (cycle 767)", () => {
    const arrErr = Object.assign([], { ok: false, error: "Unauthorized", name: "NotAllowedError", message: "denied" });
    assert.equal(formatVoiceClientError(arrErr), VOICE_START_FAILED);
    assert.equal(formatMicCaptureError(arrErr), null);
  });
});
