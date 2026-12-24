import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { readVoiceSecretsFile, resolveVoiceApiKey, voiceKeyConfigured } from "./keys.ts";

describe("voice keys", () => {
  it("reads the box-style secrets file", () => {
    const dir = mkdtempSync(join(tmpdir(), "voice-keys-"));
    const path = join(dir, "xai_voice.env");
    writeFileSync(path, "XAI_VOICE_API_KEY=xai-test-from-file\n");
    try {
      assert.equal(readVoiceSecretsFile(path), "xai-test-from-file");
      const env: Record<string, string | undefined> = {};
      assert.equal(resolveVoiceApiKey(env, path), "xai-test-from-file");
      assert.equal(env.XAI_VOICE_API_KEY, "xai-test-from-file");
      assert.equal(voiceKeyConfigured({}, path), true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("prefers env over the secrets file", () => {
    const dir = mkdtempSync(join(tmpdir(), "voice-keys-"));
    const path = join(dir, "xai_voice.env");
    writeFileSync(path, "XAI_VOICE_API_KEY=xai-from-file\n");
    try {
      assert.equal(resolveVoiceApiKey({ XAI_VOICE_API_KEY: "xai-from-env" }, path), "xai-from-env");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles BOM, CRLF, quoted blank lines, and skips empty earlier key entries", () => {
    const dir = mkdtempSync(join(tmpdir(), "voice-keys-"));
    const path = join(dir, "xai_voice.env");
    writeFileSync(
      path,
      '\uFEFF# comment\r\nXAI_VOICE_API_KEY="   "\r\nexport VOICE_API_KEY=\'  xai-valid-key  \'\r\n',
    );
    try {
      assert.equal(readVoiceSecretsFile(path), "xai-valid-key");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns undefined instead of throwing when path is a directory or blank", () => {
    const dir = mkdtempSync(join(tmpdir(), "voice-keys-"));
    try {
      assert.equal(readVoiceSecretsFile(dir), undefined);
      assert.equal(readVoiceSecretsFile("   "), undefined);
      assert.equal(readVoiceSecretsFile(null as unknown as string), undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports frozen env objects and rejects whitespace/control-only env values", () => {
    const dir = mkdtempSync(join(tmpdir(), "voice-keys-"));
    const path = join(dir, "xai_voice.env");
    writeFileSync(path, "XAI_VOICE_API_KEY=xai-from-file-frozen\n");
    try {
      const frozen = Object.freeze({ XAI_VOICE_API_KEY: "   ", VOICE_API_KEY: "bad\x07key" });
      assert.equal(resolveVoiceApiKey(frozen, path), "xai-from-file-frozen");
      assert.equal(voiceKeyConfigured(frozen, path), true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
