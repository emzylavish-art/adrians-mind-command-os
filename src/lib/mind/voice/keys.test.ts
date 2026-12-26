import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { MAX_SECRETS_PATH_CHARS, MAX_VOICE_API_KEY_CHARS, readVoiceSecretsFile, resolveVoiceApiKey, voiceKeyConfigured } from "./keys.ts";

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

  it("rejects NUL paths, oversized secret files, non-ASCII/spaced keys, and throwing env getters (cycle 667)", () => {
    const dir = mkdtempSync(join(tmpdir(), "voice-keys-"));
    const inlineCommentPath = join(dir, "inline.env");
    const hugePath = join(dir, "huge.env");
    writeFileSync(
      inlineCommentPath,
      "XAI_VOICE_API_KEY=xai-bad space\nVOICE_API_KEY=xai-nonascii-é\nXAI_VOICE_API_KEY=xai-clean-key # inline comment\n",
    );
    writeFileSync(hugePath, "XAI_VOICE_API_KEY=" + "a".repeat(70 * 1024) + "\n");
    try {
      assert.equal(readVoiceSecretsFile("/tmp/bad\0path.env"), undefined);
      assert.equal(readVoiceSecretsFile(hugePath), undefined);
      assert.equal(readVoiceSecretsFile(inlineCommentPath), "xai-clean-key");

      const hostileEnv = {} as Record<string, string | undefined>;
      Object.defineProperty(hostileEnv, "XAI_VOICE_API_KEY", {
        get() {
          throw new Error("getter exploded");
        },
      });
      assert.equal(resolveVoiceApiKey(hostileEnv, inlineCommentPath), "xai-clean-key");
      assert.equal(
        resolveVoiceApiKey({ XAI_VOICE_API_KEY: "xai-has space", VOICE_API_KEY: "xai-emoji-😀" }, inlineCommentPath),
        "xai-clean-key",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("bounds secrets file line scans to 1024 lines and rejects control characters in paths (cycle 703)", () => {
    assert.equal(readVoiceSecretsFile("/tmp/bad\npath.env"), undefined);
    assert.equal(readVoiceSecretsFile("/tmp/bad\rpath.env"), undefined);
    const dir = mkdtempSync(join(tmpdir(), "voice-keys-703-"));
    try {
      const deepPath = join(dir, "many-lines.env");
      writeFileSync(deepPath, "\n".repeat(1030) + "XAI_VOICE_API_KEY=xai-too-deep\n", "utf8");
      assert.equal(readVoiceSecretsFile(deepPath), undefined);

      const shallowPath = join(dir, "within-cap.env");
      writeFileSync(shallowPath, "\n".repeat(20) + "XAI_VOICE_API_KEY=xai-within-cap\n", "utf8");
      assert.equal(readVoiceSecretsFile(shallowPath), "xai-within-cap");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects oversized secret paths and oversized env/file API keys (cycle 759)", () => {
    const hugePath = "/" + "a".repeat(MAX_SECRETS_PATH_CHARS + 1);
    assert.equal(readVoiceSecretsFile(hugePath), undefined);

    const dir = mkdtempSync(join(tmpdir(), "voice-keys-759-"));
    try {
      const envFile = join(dir, "keys.env");
      const hugeKey = "xai-" + "k".repeat(MAX_VOICE_API_KEY_CHARS + 1);
      writeFileSync(
        envFile,
        `XAI_VOICE_API_KEY=${hugeKey}\nXAI_VOICE_API_KEY=xai-valid-key-759\n`,
        "utf8",
      );
      assert.equal(readVoiceSecretsFile(envFile), "xai-valid-key-759");
      assert.equal(
        resolveVoiceApiKey({ XAI_VOICE_API_KEY: hugeKey, VOICE_API_KEY: hugeKey }, envFile),
        "xai-valid-key-759",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("rejects array env objects and caps line-splitting on newline-flooded secret files (cycle 768)", () => {
    const dir = mkdtempSync(join(tmpdir(), "voice-keys-768-"));
    try {
      const envFile = join(dir, "keys.env");
      writeFileSync(envFile, "XAI_VOICE_API_KEY=xai-from-file-768\n", "utf8");

      const arrEnv = [] as unknown as Record<string, string | undefined>;
      arrEnv.XAI_VOICE_API_KEY = "xai-from-array-should-ignore";
      // Must ignore array env's key, fall back to file, and not mutate the array.
      assert.equal(resolveVoiceApiKey(arrEnv, envFile), "xai-from-file-768");
      assert.equal(arrEnv.XAI_VOICE_API_KEY, "xai-from-array-should-ignore");

      const floodFile = join(dir, "flood.env");
      writeFileSync(floodFile, "\n".repeat(4000) + "XAI_VOICE_API_KEY=xai-after-flood\n", "utf8");
      assert.equal(readVoiceSecretsFile(floodFile), undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
