import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_VOICE_SETTINGS,
  liveVoiceMissingNotice,
  loadVoiceSettings,
  saveVoiceSettings,
  unusedUntilLiveNotice,
  VOICE_SETTINGS_KEY,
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

  it("rejects non-object JSON payloads (null, array, primitives) cleanly", () => {
    for (const raw of ["null", "[1,2,3]", "123", '"hello"', "true"]) {
      const storage = { getItem: () => raw };
      assert.deepEqual(loadVoiceSettings(storage), DEFAULT_VOICE_SETTINGS);
    }
  });

  it("sanitizes invalid enum values, wrong field types, and unknown keys", () => {
    const storage = {
      getItem: () =>
        JSON.stringify({
          personality: "evil",
          activation: 42,
          speed: "warp",
          audioSource: null,
          microphoneId: 999,
          openInVoiceMode: "yes",
          voiceId: "bogus",
          injectedKey: "nope",
        }),
    };
    const loaded = loadVoiceSettings(storage);
    assert.deepEqual(loaded, DEFAULT_VOICE_SETTINGS);
    assert.equal("injectedKey" in loaded, false);
  });

  it("labels unused prefs until live voice is connected", () => {
    assert.match(unusedUntilLiveNotice(), /not used until live voice/i);
  });

  it("refuses live voice without a provider key", () => {
    assert.match(liveVoiceMissingNotice(false), /XAI_API_KEY/);
  });
});
