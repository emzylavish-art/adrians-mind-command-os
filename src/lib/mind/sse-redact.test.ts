import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  collectEnvSecrets,
  createSseHoldbackRedactor,
  redactSecretsText,
  SAFE_MIDSTREAM_ERROR,
} from "./sse-redact.ts";

describe("Nyx v0.13.9 SSE holdback redactor", () => {
  const custom40 = "CUSTOMSECRET_0123456789_ABCDEFGHIJKLMNOP";

  it("exposes safe midstream error and collects env secrets without short junk", () => {
    assert.ok(SAFE_MIDSTREAM_ERROR.length > 10);
    const collected = collectEnvSecrets({
      GROQ_API_KEY: "gsk_short123",
      GEMINI_API_KEY: "AIzaSyValidTestKey987654",
      CUSTOM_API_KEY: "too-short",
      OTHER_SECRET: "123456789012345",
      UNRELATED: "not-a-secret-1234567890",
    });
    assert.ok(collected.includes("gsk_short123"));
    assert.ok(collected.includes("AIzaSyValidTestKey987654"));
    assert.ok(collected.includes("123456789012345"));
    assert.equal(collected.includes("too-short"), false);
    assert.equal(collected.includes("not-a-secret-1234567890"), false);
  });

  it("redacts prefix tokens and exact secrets split 1-char at a time", () => {
    const samples = [
      `Key is ${custom40} done.`,
      "Groq gsk_1234567890abcdef1234567890 ok.",
      "Gemini AIzaSyTestKey12345678901234567890 end.",
      "OpenAI sk-proj1234567890abcdef1234567890 end.",
      "Header Bearer superSecretBearerTokenValue1234567890 done.",
    ];
    for (const sample of samples) {
      const redactor = createSseHoldbackRedactor([custom40]);
      let out = "";
      for (const ch of sample) out += redactor.push(ch);
      out += redactor.flush();
      assert.equal(out.includes(custom40), false, sample);
      assert.equal(out.includes("gsk_1234567890"), false, sample);
      assert.equal(out.includes("AIzaSyTestKey"), false, sample);
      assert.equal(out.includes("sk-proj1234567890"), false, sample);
      assert.equal(out.includes("superSecretBearerTokenValue"), false, sample);
      assert.match(out, /\[redacted\]/);
    }
  });

  it("redacts secrets split across arbitrary 2-char and mid-secret boundaries", () => {
    const text = `prefix ${custom40} middle gsk_abcdefghijklmnop12345678 suffix`;
    const redactor = createSseHoldbackRedactor([custom40]);
    let emitted = "";
    for (let i = 0; i < text.length; i += 2) {
      emitted += redactor.push(text.slice(i, i + 2));
    }
    emitted += redactor.flush();
    assert.equal(emitted.includes(custom40.slice(0, 12)), false);
    assert.equal(emitted.includes("gsk_abcd"), false);
    assert.match(emitted, /^prefix \[redacted\] middle \[redacted\] suffix$/);
  });

  it("preserves normal prose, JSON, and UTF-8 losslessly after flush", () => {
    const text = 'Hello Adrian! {"ok":true,"note":"café 🚀 — all systems ready"} end.';
    const redactor = createSseHoldbackRedactor([custom40]);
    let emitted = "";
    for (let i = 0; i < text.length; i += 7) {
      emitted += redactor.push(text.slice(i, i + 7));
    }
    emitted += redactor.flush();
    assert.equal(emitted, text);
  });

  it("redactSecretsText redacts Bearer and prefix tokens directly", () => {
    const out = redactSecretsText("Authorization: Bearer abc123xyz and key=sk-live999888");
    assert.equal(out, "Authorization: Bearer [redacted] and key=[redacted]");
  });

  it("redacts >80-char gsk_ and Bearer secrets fed 1 char at a time with exact output", () => {
    const text = `${"A".repeat(80)} gsk_${"x".repeat(82)} Bearer ${"b".repeat(82)} end`;
    const redactor = createSseHoldbackRedactor([]);
    let out = "";
    for (const ch of text) out += redactor.push(ch);
    out += redactor.flush();
    assert.equal(out, `${"A".repeat(80)} [redacted] Bearer [redacted] end`);
  });

  it("redacts an unterminated secret token at stream EOF on flush()", () => {
    const redactor = createSseHoldbackRedactor([]);
    let out = redactor.push("token=sk-live99999999");
    out += redactor.flush();
    assert.equal(out, "token=[redacted]");
  });
});
