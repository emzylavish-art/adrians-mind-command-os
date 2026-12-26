import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_VOICE_SETTINGS,
  liveVoiceMissingNotice,
  VOICE_SETTINGS_UNUSED_UNTIL_LIVE,
  loadVoiceSettings,
  normalizeVoiceSettings,
  personalityPrompt,
  saveVoiceSettings,
  unusedUntilLiveNotice,
  VOICE_SETTINGS_KEY,
  MAX_SETTINGS_JSON_CHARS,
  MAX_DEVICE_FIELD_CHARS,
  MAX_RAW_DEVICE_FIELD_CHARS,
  type VoicePersonality,
  type VoiceSettings,
} from "./settings.ts";

describe("voice settings", () => {
  it("round-trips settings in storage without inventing devices", () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (key: string) => mem.get(key) ?? null,
      setItem: (key: string, value: string) => {
        mem.set(key, value);
      },
    };
    const next = { ...DEFAULT_VOICE_SETTINGS, personality: "therapist" as const, openInVoiceMode: true };
    saveVoiceSettings(storage, next);
    assert.ok(mem.get(VOICE_SETTINGS_KEY));
    const loaded = loadVoiceSettings(storage);
    assert.equal(loaded.personality, "therapist");
    assert.equal(loaded.openInVoiceMode, true);
    assert.equal(loaded.microphoneId, "");
  });

  it("rejects non-object JSON payloads (null, array, primitives) and oversized strings cleanly", () => {
    for (const raw of ["null", "[1,2,3]", "123", '"hello"', "true", "x".repeat(20_000)]) {
      const storage = { getItem: () => raw };
      assert.deepEqual(loadVoiceSettings(storage), DEFAULT_VOICE_SETTINGS);
    }
    assert.deepEqual(loadVoiceSettings(null), DEFAULT_VOICE_SETTINGS);
    assert.deepEqual(loadVoiceSettings({} as unknown as Pick<Storage, "getItem">), DEFAULT_VOICE_SETTINGS);
  });

  it("sanitizes invalid enum values, wrong field types, control/BiDi chars, and unknown keys on load and save", () => {
    const storage = {
      getItem: () =>
        JSON.stringify({
          personality: "evil",
          activation: 42,
          speed: "warp",
          audioSource: "   \u0000\u202e   ",
          microphoneId: "mic-1\u0007\u202e" + "a".repeat(300),
          openInVoiceMode: "yes",
          voiceId: "bogus",
          injectedKey: "nope",
        }),
    };
    const loaded = loadVoiceSettings(storage);
    assert.equal(loaded.personality, DEFAULT_VOICE_SETTINGS.personality);
    assert.equal(loaded.activation, DEFAULT_VOICE_SETTINGS.activation);
    assert.equal(loaded.speed, DEFAULT_VOICE_SETTINGS.speed);
    assert.equal(loaded.audioSource, DEFAULT_VOICE_SETTINGS.audioSource);
    assert.equal(loaded.microphoneId.length, 256);
    assert.ok(loaded.microphoneId.startsWith("mic-1a"));
    assert.equal(loaded.openInVoiceMode, false);
    assert.equal(loaded.voiceId, DEFAULT_VOICE_SETTINGS.voiceId);
    assert.equal("injectedKey" in loaded, false);

    // saveVoiceSettings also sanitizes before writing
    const mem = new Map<string, string>();
    const writeStorage = {
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
    };
    saveVoiceSettings(writeStorage, {
      personality: "evil",
      activation: "push_to_talk",
      speed: "fast",
      audioSource: "usb\u0000-mic",
      microphoneId: "  dev-42\u202e ",
      openInVoiceMode: true,
      voiceId: "ara",
      extra: "strip-me",
    } as unknown as VoiceSettings);
    const saved = JSON.parse(mem.get(VOICE_SETTINGS_KEY) ?? "{}") as Record<string, unknown>;
    assert.equal(saved.personality, "adrian");
    assert.equal(saved.audioSource, "usb-mic");
    assert.equal(saved.microphoneId, "dev-42");
    assert.equal("extra" in saved, false);

    // Strips C1 controls and avoids splitting a UTF-16 surrogate pair at the 256-char boundary
    const boundaryMic = "a".repeat(255) + "🎙️";
    const norm = normalizeVoiceSettings({
      audioSource: "mic\u0085\u009F-1",
      microphoneId: boundaryMic,
    });
    assert.equal(norm.audioSource, "mic-1");
    assert.equal(norm.microphoneId.length, 255);
    assert.equal(norm.microphoneId, "a".repeat(255));
  });

  it("keeps DEFAULT_VOICE_SETTINGS frozen and defaults unknown personalityPrompt inputs to adrian", () => {
    assert.equal(Object.isFrozen(DEFAULT_VOICE_SETTINGS), true);
    assert.deepEqual(normalizeVoiceSettings(undefined), DEFAULT_VOICE_SETTINGS);
    assert.match(personalityPrompt("adrian"), /Adrian's Mind/);
    assert.match(personalityPrompt("therapist"), /therapist-style/);
    assert.match(personalityPrompt("unknown" as unknown as VoicePersonality), /Adrian's Mind/);
  });

  it("labels unused prefs until live voice is connected", () => {
    assert.match(unusedUntilLiveNotice(), /not used until live voice/i);
  });

  it("refuses live voice without a provider key", () => {
    assert.match(liveVoiceMissingNotice(false), /XAI_API_KEY/);
    assert.match(liveVoiceMissingNotice(true), /No live voice session/);
  });

  it("freezes VOICE_SETTINGS_UNUSED_UNTIL_LIVE, strips ALM bidi mark, and enforces strict boolean in liveVoiceMissingNotice (cycle 669)", () => {
    assert.equal(Object.isFrozen(VOICE_SETTINGS_UNUSED_UNTIL_LIVE), true);
    const norm = normalizeVoiceSettings({
      audioSource: "\u061Cusb-mic\u200F",
      microphoneId: "\u061Cdev-9",
    });
    assert.equal(norm.audioSource, "usb-mic");
    assert.equal(norm.microphoneId, "dev-9");
    assert.match(liveVoiceMissingNotice("true" as unknown as boolean), /XAI_API_KEY/);
    assert.match(liveVoiceMissingNotice(1 as unknown as boolean), /XAI_API_KEY/);
  });

  it("single-reads hostile/throwing getters, bounds raw device scans, and single-reads storage methods (cycle 700)", () => {
    let personalityReads = 0;
    const hostileInput = {
      get personality() {
        personalityReads += 1;
        return personalityReads === 1 ? "assistant" : "evil";
      },
      get activation() {
        throw new Error("hostile activation getter");
      },
      get speed() {
        throw new Error("hostile speed getter");
      },
      get audioSource() {
        return "\u0000".repeat(20_000) + "usb-mic";
      },
      get microphoneId() {
        return "mic-1" + "a".repeat(20_000);
      },
      get openInVoiceMode() {
        throw new Error("hostile boolean getter");
      },
      get voiceId() {
        return "ara";
      },
    };
    const norm = normalizeVoiceSettings(hostileInput);
    assert.equal(personalityReads, 1);
    assert.equal(norm.personality, "assistant");
    assert.equal(norm.activation, DEFAULT_VOICE_SETTINGS.activation);
    assert.equal(norm.speed, DEFAULT_VOICE_SETTINGS.speed);
    assert.equal(norm.audioSource, DEFAULT_VOICE_SETTINGS.audioSource);
    assert.equal(norm.microphoneId.length, 256);
    assert.ok(norm.microphoneId.startsWith("mic-1a"));
    assert.equal(norm.openInVoiceMode, DEFAULT_VOICE_SETTINGS.openInVoiceMode);
    assert.equal(norm.voiceId, "ara");

    let getReads = 0;
    let setReads = 0;
    const saved = new Map<string, string>();
    const hostileStorage = {
      get getItem() {
        getReads += 1;
        if (getReads > 1) return "not-a-function";
        return (k: string) => saved.get(k) ?? null;
      },
      get setItem() {
        setReads += 1;
        if (setReads > 1) return "not-a-function";
        return (k: string, v: string) => {
          saved.set(k, v);
        };
      },
    } as unknown as Pick<Storage, "getItem" | "setItem">;

    saveVoiceSettings(hostileStorage, { ...DEFAULT_VOICE_SETTINGS, personality: "therapist" });
    assert.equal(setReads, 1);
    const loaded = loadVoiceSettings(hostileStorage);
    assert.equal(getReads, 1);
    assert.equal(loaded.personality, "therapist");
  });

  it("exports limit constants and returns frozen snapshots from normalizeVoiceSettings and loadVoiceSettings (cycle 755)", () => {
    assert.equal(MAX_SETTINGS_JSON_CHARS, 16_384);
    assert.equal(MAX_DEVICE_FIELD_CHARS, 256);
    assert.equal(MAX_RAW_DEVICE_FIELD_CHARS, 4_096);

    const normalizedDefault = normalizeVoiceSettings(null);
    assert.equal(Object.isFrozen(normalizedDefault), true);

    const normalizedCustom = normalizeVoiceSettings({ personality: "assistant", audioSource: "usb-mic" });
    assert.equal(Object.isFrozen(normalizedCustom), true);

    const loadedFallback = loadVoiceSettings(null);
    assert.equal(Object.isFrozen(loadedFallback), true);

    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
    };
    saveVoiceSettings(storage, { ...DEFAULT_VOICE_SETTINGS, speed: "fast" });
    const loadedSaved = loadVoiceSettings(storage);
    assert.equal(Object.isFrozen(loadedSaved), true);
    assert.equal(loadedSaved.speed, "fast");
  });
});
