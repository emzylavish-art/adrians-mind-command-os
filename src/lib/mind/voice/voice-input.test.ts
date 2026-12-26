import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MAX_AUDIO_BASE64_CHARS,
  SPEAK_TEXT_HARD_MAX,
  SPEAK_TEXT_SEND_MAX,
  decodeAudioBase64,
  sanitizeAudioFilename,
  validateSpeakTextInput,
  validateTranscribeAudioInput,
  ALLOWED_AUDIO_MIME_BASES,
  MAX_AUDIO_MIME_CHARS,
  MAX_RAW_FILENAME_CHARS,
  audioMimeBase,
  isAllowedAudioMime,
} from "./voice-input.ts";

describe("voice-input H11", () => {
  it("speakText rejects non-string without throwing", () => {
    for (const bad of [null, undefined, 123, {}, [], true]) {
      const r = validateSpeakTextInput(bad);
      assert.equal(r.ok, false);
      if (!r.ok) assert.match(r.error, /string|Nothing to read/i);
    }
  });

  it("speakText caps length before trim and rejects oversized input", () => {
    const huge = "x".repeat(SPEAK_TEXT_HARD_MAX + 1);
    const r = validateSpeakTextInput(huge);
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.error, /too long/i);
    const ok = validateSpeakTextInput("  hello world  ");
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.text, "hello world");
  });

  it("speakText strips controls, handles leading spaces, and preserves surrogate pairs", () => {
    assert.equal(validateSpeakTextInput("\u0000\u202E\u0085").ok, false);
    const leadingSpaces = validateSpeakTextInput(" ".repeat(SPEAK_TEXT_SEND_MAX + 20) + "hello");
    assert.equal(leadingSpaces.ok, true);
    if (leadingSpaces.ok) assert.equal(leadingSpaces.text, "hello");

    const withEmoji = "a".repeat(SPEAK_TEXT_SEND_MAX - 1) + "😀tail";
    const clamped = validateSpeakTextInput(withEmoji);
    assert.equal(clamped.ok, true);
    if (clamped.ok) {
      assert.equal(clamped.text.length, SPEAK_TEXT_SEND_MAX - 1);
      assert.equal(clamped.text.charCodeAt(clamped.text.length - 1), "a".charCodeAt(0));
    }
  });

  it("transcribe rejects non-string audioBase64 before decode", () => {
    const r = validateTranscribeAudioInput({ audioBase64: 12345 });
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.error, /not a string/i);
    assert.equal(validateTranscribeAudioInput([]).ok, false);
  });

  it("transcribe rejects oversized base64 BEFORE decode", () => {
    const oversized = "A".repeat(MAX_AUDIO_BASE64_CHARS + 1);
    const r = validateTranscribeAudioInput({ audioBase64: oversized });
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.error, /too large/i);
    // decode must never be attempted — validate alone rejects
    assert.equal(decodeAudioBase64(oversized).ok, false);
  });

  it("transcribe allowlists mime and sanitises filename", () => {
    const badMime = validateTranscribeAudioInput({
      audioBase64: Buffer.from("0123456789abcdef0123456789abcdef").toString("base64"),
      mime: "text/html",
      filename: "../../etc/passwd<script>.wav",
    });
    assert.equal(badMime.ok, false);
    if (!badMime.ok) assert.match(badMime.error, /not supported/i);

    const ok = validateTranscribeAudioInput({
      audioBase64: Buffer.from("0123456789abcdef0123456789abcdef").toString("base64"),
      mime: "audio/webm;codecs=opus",
      filename: "../../evil name!!.webm",
    });
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.mime, "audio/webm");
      assert.equal(ok.filename.includes(".."), false);
      assert.equal(ok.filename.includes("/"), false);
      assert.match(ok.filename, /\.webm$/);
    }
  });

  it("sanitizeAudioFilename strips paths, collapses double dots, and preserves extension within cap", () => {
    const name = sanitizeAudioFilename("a/b/c/" + "z".repeat(120) + ".wav", "audio/wav");
    assert.ok(name.length <= 64);
    assert.equal(name.includes("/"), false);
    assert.match(name, /\.wav$/);

    const dots = sanitizeAudioFilename("foo..bar...baz.ogg", "audio/ogg");
    assert.equal(dots.includes(".."), false);
    assert.match(dots, /\.ogg$/);

    const sym = sanitizeAudioFilename("!!!", "audio/mpeg");
    assert.equal(sym, "dictation.mp3");
  });

  it("decodeAudioBase64 rejects empty/tiny, non-string, and malformed base64 payloads honestly", () => {
    const r = decodeAudioBase64(Buffer.from("hi").toString("base64"));
    assert.equal(r.ok, false);
    assert.equal(decodeAudioBase64(null as unknown as string).ok, false);
    assert.equal(decodeAudioBase64("!!!not-valid-base64-at-all!!!".repeat(4)).ok, false);
    const valid = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
    const withNewline = valid.slice(0, 16) + "\n" + valid.slice(16);
    const ok = decodeAudioBase64(withNewline);
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.bytes.length, 32);
    // Reject non-canonical base64 padding where length % 4 !== 0
    assert.equal(decodeAudioBase64("A".repeat(44) + "==").ok, false);
    assert.equal(decodeAudioBase64("A".repeat(45) + "=").ok, false);
  });

  it("handles hostile getters on transcribe input and strips bidi marks in filenames/speak text (cycle 671)", () => {
    const hostileInput = Object.defineProperty({}, "audioBase64", {
      get() {
        throw new Error("hostile getter");
      },
    });
    const res = validateTranscribeAudioInput(hostileInput);
    assert.equal(res.ok, false);
    if (!res.ok) assert.match(res.error, /could not be read/i);

    assert.equal(sanitizeAudioFilename("\u202e\u061cdir/clip.wav", "audio/wav"), "clip.wav");
    assert.equal(validateSpeakTextInput("\u061C\u200E\u200F   ").ok, false);
  });
  it("freezes ALLOWED_AUDIO_MIME_BASES and all VoiceInputResult snapshots and strips control chars in mime base (cycle 703)", () => {
    assert.equal(Object.isFrozen(ALLOWED_AUDIO_MIME_BASES), true);
    const speakOk = validateSpeakTextInput("hello");
    const speakErr = validateSpeakTextInput("");
    assert.equal(Object.isFrozen(speakOk), true);
    assert.equal(Object.isFrozen(speakErr), true);

    assert.equal(audioMimeBase("audio/webm\u202e; codecs=opus"), "audio/webm");
    const b64 = Buffer.alloc(64, 7).toString("base64");
    const txOk = validateTranscribeAudioInput({ audioBase64: b64, mime: "audio/webm\u202e; codecs=opus" });
    const txErr = validateTranscribeAudioInput(null);
    assert.equal(txOk.ok, true);
    assert.equal(Object.isFrozen(txOk), true);
    assert.equal(Object.isFrozen(txErr), true);

    const decOk = decodeAudioBase64(b64);
    const decErr = decodeAudioBase64("not-valid!!!");
    assert.equal(decOk.ok, true);
    assert.equal(Object.isFrozen(decOk), true);
    assert.equal(Object.isFrozen(decErr), true);
  });

  it("bounds oversized mime and filename strings before regex normalization (Cycle 752)", () => {
    assert.equal(MAX_AUDIO_MIME_CHARS, 256);
    assert.equal(MAX_RAW_FILENAME_CHARS, 1_024);

    const hugeMime = "audio/webm; codecs=" + "x".repeat(100_000);
    assert.equal(audioMimeBase(hugeMime), "audio/webm");
    assert.equal(isAllowedAudioMime(hugeMime), true);

    const hugeInvalidMime = " ".repeat(1_000) + "audio/webm";
    assert.equal(audioMimeBase(hugeInvalidMime), "");
    assert.equal(isAllowedAudioMime(hugeInvalidMime), false);

    const hugePathFilename = "dir/".repeat(50_000) + "voice-clip.wav";
    assert.equal(sanitizeAudioFilename(hugePathFilename, "audio/wav"), "voice-clip.wav");
  });
});
