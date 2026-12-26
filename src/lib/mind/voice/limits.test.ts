import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clampOllamaTranscript,
  clampSpeakText,
  clampWithoutSplitSurrogate,
  MAX_OLLAMA_TRANSCRIPT_CHARS,
  MAX_RAW_VOICE_TRANSCRIPT_CHARS,
  MAX_SPEAK_CHARS,
  MAX_VOICE_TRANSCRIPT_CHARS,
  sanitizeVoiceTranscript,
  stripControlChars,
} from "./limits.ts";

describe("voice limits", () => {
  it("rejects empty/garbage and huge transcripts with visible errors", () => {
    assert.equal(sanitizeVoiceTranscript("   ").ok, false);
    assert.equal(sanitizeVoiceTranscript(null).ok, false);
    const cleaned = sanitizeVoiceTranscript("\u0000hi\u0007there");
    assert.equal(cleaned.ok, true);
    if (cleaned.ok) assert.equal(cleaned.text, "hithere");
    const huge = "a".repeat(MAX_VOICE_TRANSCRIPT_CHARS + 1);
    const bad = sanitizeVoiceTranscript(huge);
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.match(bad.error, /too long/);
  });

  it("clamps Speak text and strips controls", () => {
    assert.equal(stripControlChars("a\u0000b"), "ab");
    assert.equal(clampSpeakText("  hi  "), "hi");
    assert.equal(clampSpeakText("x".repeat(MAX_SPEAK_CHARS + 50)).length, MAX_SPEAK_CHARS);
  });

  it("strips C1 and BiDi controls and rejects control-only transcripts", () => {
    assert.equal(stripControlChars("hi\u0085\u202E\u2066there"), "hithere");
    assert.equal(sanitizeVoiceTranscript("\u0085\u202E\u2069").ok, false);
  });

  it("handles non-string inputs safely in stripControlChars and clampers", () => {
    assert.equal(stripControlChars(null as unknown as string), "");
    assert.equal(clampSpeakText(undefined as unknown as string), "");
    assert.equal(clampOllamaTranscript(123 as unknown as string), "");
  });

  it("avoids splitting UTF-16 surrogate pairs at clamp boundaries", () => {
    const speakInput = "a".repeat(MAX_SPEAK_CHARS - 1) + "😀tail";
    const speakOut = clampSpeakText(speakInput);
    assert.equal(speakOut.length, MAX_SPEAK_CHARS - 1);
    assert.equal(speakOut.charCodeAt(speakOut.length - 1), "a".charCodeAt(0));

    const ollamaInput = "b".repeat(MAX_OLLAMA_TRANSCRIPT_CHARS - 1) + "😀tail";
    const ollamaOut = clampOllamaTranscript(ollamaInput);
    assert.equal(ollamaOut.length, MAX_OLLAMA_TRANSCRIPT_CHARS - 1);
    assert.equal(ollamaOut.charCodeAt(ollamaOut.length - 1), "b".charCodeAt(0));
  });

  it("rejects massive raw control-stuffed transcripts and guards invalid clamp limits (cycle 667)", () => {
    const rawBomb = "\u0000".repeat(MAX_RAW_VOICE_TRANSCRIPT_CHARS + 1) + "hi";
    const bad = sanitizeVoiceTranscript(rawBomb);
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.match(bad.error, /too long/);

    assert.equal(clampWithoutSplitSurrogate("hello", 0), "");
    assert.equal(clampWithoutSplitSurrogate("hello", -5), "");
    assert.equal(clampWithoutSplitSurrogate("hello", Number.NaN), "");
    assert.equal(clampWithoutSplitSurrogate(null as unknown as string, 10), "");
  });
  it("strips ALM/LRM/RLM BiDi marks, bounds raw scans, guards fractional limits, and freezes results (cycle 699)", () => {
    assert.equal(stripControlChars("hi\u061C\u200E\u200Fthere"), "hithere");
    assert.equal(sanitizeVoiceTranscript("\u061C\u200E\u200F").ok, false);
    assert.equal(clampWithoutSplitSurrogate("hello", 0.5), "");

    const hugeSpeak = "a".repeat(MAX_RAW_VOICE_TRANSCRIPT_CHARS + 5_000);
    assert.equal(clampSpeakText(hugeSpeak).length, MAX_SPEAK_CHARS);
    assert.equal(clampOllamaTranscript(hugeSpeak).length, MAX_OLLAMA_TRANSCRIPT_CHARS);

    const okRes = sanitizeVoiceTranscript("hello");
    assert.equal(Object.isFrozen(okRes), true);
    const errRes = sanitizeVoiceTranscript("");
    assert.equal(Object.isFrozen(errRes), true);
  });
});
