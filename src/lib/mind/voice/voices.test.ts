import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_XAI_VOICE,
  XAI_BUILTIN_VOICES,
  XAI_VOICE_DOCS_URL,
  VOICE_CHOICE_STORAGE_KEY,
  isAllowedXaiVoice,
  readStoredVoiceChoice,
  resolveXaiVoiceId,
  voiceDisplayName,
  writeStoredVoiceChoice,
  type XaiBuiltinVoice,
} from "./voices.ts";

function memoryStorage(seed: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(seed));
  return {
    _map: map,
    writes: 0,
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      this.writes += 1;
      map.set(key, value);
    },
  };
}

describe("xAI voice picker allowlist", () => {
  it("cites docs and includes official names", () => {
    assert.equal(XAI_VOICE_DOCS_URL, "https://docs.x.ai/docs/guides/voice");
    assert.ok(XAI_BUILTIN_VOICES.includes("eve"));
    assert.ok(XAI_BUILTIN_VOICES.includes("ara"));
    assert.ok(XAI_BUILTIN_VOICES.includes("leo"));
    assert.ok(XAI_BUILTIN_VOICES.includes("rex"));
    assert.ok(XAI_BUILTIN_VOICES.includes("sal"));
    assert.equal(DEFAULT_XAI_VOICE, "eve");
  });

  it("falls back on corrupt storage and rewrites", () => {
    assert.equal(resolveXaiVoiceId("not-a-voice"), "eve");
    assert.equal(isAllowedXaiVoice("eve"), true);
    assert.equal(isAllowedXaiVoice("bogus"), false);
    const storage = memoryStorage({ [VOICE_CHOICE_STORAGE_KEY]: "CORRUPT!!!" });
    assert.equal(readStoredVoiceChoice(storage), "eve");
    assert.equal(storage._map.get(VOICE_CHOICE_STORAGE_KEY), "eve");
    assert.equal(writeStoredVoiceChoice("leo", storage), "leo");
    assert.equal(storage._map.get(VOICE_CHOICE_STORAGE_KEY), "leo");
  });

  it("does not write to empty storage on pure read", () => {
    const storage = memoryStorage();
    assert.equal(readStoredVoiceChoice(storage), "eve");
    assert.equal(storage.writes, 0);
    assert.equal(storage._map.has(VOICE_CHOICE_STORAGE_KEY), false);
  });

  it("guards invalid runtime fallback in resolveXaiVoiceId", () => {
    assert.equal(resolveXaiVoiceId("invalid", "also-invalid" as unknown as XaiBuiltinVoice), DEFAULT_XAI_VOICE);
    assert.equal(resolveXaiVoiceId("invalid", "ara"), "ara");
  });

  it("freezes allowlist and guards malformed storage and invalid voiceDisplayName inputs", () => {
    assert.equal(Object.isFrozen(XAI_BUILTIN_VOICES), true);
    assert.equal(readStoredVoiceChoice({} as unknown as Storage), DEFAULT_XAI_VOICE);
    assert.equal(writeStoredVoiceChoice("ara", {} as unknown as Storage), "ara");
    assert.equal(
      readStoredVoiceChoice({
        getItem: () => "CORRUPT",
      } as unknown as Storage),
      DEFAULT_XAI_VOICE,
    );
    assert.equal(voiceDisplayName("ara"), "Ara");
    assert.equal(voiceDisplayName(null as unknown as XaiBuiltinVoice), "Eve");
    assert.equal(voiceDisplayName("" as unknown as XaiBuiltinVoice), "Eve");
    assert.equal(voiceDisplayName("not-a-voice" as unknown as XaiBuiltinVoice), "Eve");
  });

  it("fails safe on hostile storage property getters without throwing (cycle 671)", () => {
    const hostileRead = Object.defineProperty({}, "getItem", {
      get() {
        throw new Error("SecurityError");
      },
    });
    assert.equal(readStoredVoiceChoice(hostileRead as unknown as Storage), DEFAULT_XAI_VOICE);

    const hostileWrite = Object.defineProperty({}, "setItem", {
      get() {
        throw new Error("SecurityError");
      },
    });
    assert.equal(writeStoredVoiceChoice("ara", hostileWrite as unknown as Storage), "ara");

    const hostileRewrite = {
      getItem: () => "CORRUPT",
      get setItem() {
        throw new Error("SecurityError");
      },
    };
    assert.equal(readStoredVoiceChoice(hostileRewrite as unknown as Storage), DEFAULT_XAI_VOICE);
  });
  it("single-reads storage.getItem and storage.setItem via .call(storage) against flipping getters (cycle 701)", () => {
    let getReads = 0;
    let setReads = 0;
    let savedValue = "";
    const flippingStorage = {
      tag: "ok",
      get getItem() {
        getReads += 1;
        if (getReads > 1) throw new Error("TOCTOU getItem");
        return function (this: { tag: string }) {
          assert.equal(this.tag, "ok");
          return "CORRUPT_VOICE";
        };
      },
      get setItem() {
        setReads += 1;
        if (setReads > 1) throw new Error("TOCTOU setItem");
        return function (this: { tag: string }, _key: string, value: string) {
          assert.equal(this.tag, "ok");
          savedValue = value;
        };
      },
    };
    assert.equal(readStoredVoiceChoice(flippingStorage as unknown as Storage), DEFAULT_XAI_VOICE);
    assert.equal(getReads, 1);
    assert.equal(setReads, 1);
    assert.equal(savedValue, DEFAULT_XAI_VOICE);

    let writeReads = 0;
    let writtenValue = "";
    const flippingWriteStorage = {
      tag: "write-ok",
      get setItem() {
        writeReads += 1;
        if (writeReads > 1) throw new Error("TOCTOU write setItem");
        return function (this: { tag: string }, _key: string, value: string) {
          assert.equal(this.tag, "write-ok");
          writtenValue = value;
        };
      },
    };
    assert.equal(writeStoredVoiceChoice("leo", flippingWriteStorage as unknown as Storage), "leo");
    assert.equal(writeReads, 1);
    assert.equal(writtenValue, "leo");
  });
});
