import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  chunkBase64,
  chunkPcm,
  loadVoiceKey,
  normalizeHttpBaseUrl,
  parseEnvSecret,
  pcm16ToWav,
  redactSecret,
  safeWsSend,
  wavToPcm16,
  MAX_CHUNKS,
  MAX_API_KEY_CHARS,
  MAX_ENV_FILE_BYTES,
  MAX_PATH_CHARS as HARNESS_MAX_PATH_CHARS,
  MAX_URL_CHARS,
  MAX_VAR_NAME_CHARS,
  MAX_WAV_BYTES,
  MAX_WAV_CHUNKS,
  MAX_WS_PAYLOAD_BYTES,
} from "./_harness_utils.mjs";
import {
  MAX_EVENT_TYPE_CHARS,
  MAX_PATH_CHARS,
  MAX_WS_MESSAGE_BYTES,
  assertValidApiKey,
  assertValidPath,
  mintClientSecret,
  parseRealtimeFrame,
} from "./live-roundtrip.mjs";
import {
  MAX_TEXT_CHARS as BR_MAX_TEXT_CHARS,
  assertSafePath as brAssertSafePath,
  boundText as brBoundText,
} from "./browser-roundtrip.mjs";
import {
  MAX_TEXT_CHARS as E2E_MAX_TEXT_CHARS,
  assertSafePath as e2eAssertSafePath,
  boundText as e2eBoundText,
  isRegularFile as e2eIsRegularFile,
} from "./e2e-voice-clickthrough.mjs";
import { assertSafeOutDir, synthesizePromptPcm } from "./roundtrip.mjs";
import { assertSafePath as viAssertSafePath, captureOnlyRoundtrip, mint, stt, tts } from "./verify-integration.mjs";

const VOICE_DIR = fileURLToPath(new URL(".", import.meta.url));

describe("scripts/voice/_harness_utils", () => {
  it("redactSecret masks xai, sk, client-secret, Bearer, gh, and AKIA tokens", () => {
    const sample =
      "Authorization: Bearer tok_abc123456789 " + "xai" + "-secretkey123456 " + "sk" + "-openai987654321 " +
      "xai-client-secret.ephemeral_999 " + "ghp" + "_1234567890abcdef " + "AKIA" + "IOSFODNN7EXAMPLE";
    const out = redactSecret(sample);
    assert.ok(!out.includes("tok_abc123456789"));
    assert.ok(!out.includes("secretkey123456"));
    assert.ok(!out.includes("openai987654321"));
    assert.ok(!out.includes("ephemeral_999"));
    assert.ok(!out.includes("1234567890abcdef"));
    assert.ok(!out.includes("IOSFODNN7EXAMPLE"));
    assert.ok(out.includes("Bearer [REDACTED]"));
    assert.ok(out.includes("xai-client-secret.[REDACTED]"));
  });

  it("parseEnvSecret and loadVoiceKey handle quotes, export prefix, comments, and whitespace env", () => {
    assert.equal(parseEnvSecret("# comment\nexport XAI_VOICE_API_KEY=\"val_one\"\n"), "val_one");
    assert.equal(parseEnvSecret("XAI_VOICE_API_KEY='val_two'"), "val_two");
    assert.equal(parseEnvSecret("XAI_VOICE_API_KEY=   "), null);

    const dir = mkdtempSync(join(tmpdir(), "voice-harness-"));
    try {
      const f = join(dir, "secret.env");
      writeFileSync(f, 'export XAI_VOICE_API_KEY="from_file_value"\n');
      assert.equal(loadVoiceKey({ env: { XAI_VOICE_API_KEY: "   " }, paths: [f] }), "from_file_value");
      assert.equal(loadVoiceKey({ env: { XAI_VOICE_API_KEY: "  from_env  " }, paths: [f] }), "from_env");
      assert.throws(() => loadVoiceKey({ env: {}, paths: [join(dir, "missing.env")] }), /XAI_VOICE_API_KEY/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("pcm16ToWav and wavToPcm16 round-trip valid PCM and reject malformed inputs", () => {
    const pcm = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
    const wav = pcm16ToWav(pcm, 24000);
    const parsed = wavToPcm16(wav);
    assert.equal(parsed.rate, 24000);
    assert.deepEqual(parsed.pcm, pcm);

    assert.throws(() => pcm16ToWav(Buffer.from([1, 2, 3]), 24000), RangeError);
    assert.throws(() => pcm16ToWav(pcm, 0), RangeError);
    assert.throws(() => wavToPcm16(Buffer.from("NOT_A_WAV")), /RIFF\/WAVE/);

    // Truncated fmt chunk must throw clean Error instead of RangeError
    const trunc = Buffer.alloc(24);
    trunc.write("RIFF", 0);
    trunc.writeUInt32LE(16, 4);
    trunc.write("WAVE", 8);
    trunc.write("fmt ", 12);
    trunc.writeUInt32LE(16, 16); // claims 16 bytes, only 4 remain
    assert.throws(() => wavToPcm16(trunc), /truncated/i);

    // Empty data chunk rejected
    const emptyWav = pcm16ToWav(Buffer.alloc(0), 24000);
    assert.throws(() => wavToPcm16(emptyWav), /non-empty data/);
  });

  it("chunkPcm and chunkBase64 validate bytesPerChunk and split accurately", () => {
    const buf = Buffer.from([0, 1, 2, 3, 4]);
    assert.equal(chunkPcm(buf, 2).length, 3);
    assert.deepEqual(
      chunkBase64(buf, 2).map((b) => Buffer.from(b, "base64")),
      [Buffer.from([0, 1]), Buffer.from([2, 3]), Buffer.from([4])],
    );
    assert.throws(() => chunkPcm(buf, 0), RangeError);
    assert.throws(() => chunkPcm(buf, -4), RangeError);
    assert.throws(() => chunkBase64(buf, 1.5), RangeError);
  });

  it("safeWsSend skips closed sockets and sends JSON on open sockets", () => {
    const sent = [];
    assert.equal(safeWsSend({ readyState: 3, send: () => sent.push("x") }, { a: 1 }), false);
    assert.equal(sent.length, 0);
    assert.equal(safeWsSend({ readyState: 1, send: (s) => sent.push(s) }, { a: 1 }), true);
    assert.deepEqual(sent, ['{"a":1}']);
  });
});

describe("scripts/voice harness guardrails (Cycle 635)", () => {
  it("verify-integration captureOnlyRoundtrip skips cleanly when secret is missing", async () => {
    const res = await captureOnlyRoundtrip(null, Buffer.alloc(16));
    assert.equal(res.skipped, true);
    assert.equal(res.reason, "client_secret_missing");
    assert.equal(res.forceAudioBytes, 0);
  });

  it("live-roundtrip computes ok honestly and counts audioDeltasAfterCancel outside firstAudioAtMs", () => {
    const src = readFileSync(join(VOICE_DIR, "live-roundtrip.mjs"), "utf8");
    assert.ok(!/\bok:\s*true\b/.test(src), "live-roundtrip must not hardcode ok: true");
    assert.ok(/\}\s*else if\s*\(metrics\.bargeCancelSent\)/.test(src));
    assert.ok(src.includes('ws.on("close"'));
  });

  it("roundtrip, browser-roundtrip, and e2e-voice-clickthrough apply timeouts, redaction, and safe cleanup", () => {
    const rt = readFileSync(join(VOICE_DIR, "roundtrip.mjs"), "utf8");
    assert.ok(rt.includes("AbortSignal.timeout("));
    assert.ok(rt.includes("timeout: 30_000"));
    assert.ok(rt.includes("websocket closed early"));

    const br = readFileSync(join(VOICE_DIR, "browser-roundtrip.mjs"), "utf8");
    assert.ok(br.includes("browser?.close().catch"));
    assert.ok(br.includes("redactSecret("));

    const e2e = readFileSync(join(VOICE_DIR, "e2e-voice-clickthrough.mjs"), "utf8");
    assert.ok(e2e.includes("mkdirSync(dirname(ROUNDTRIP_OUT)"));
    assert.ok(e2e.includes("spamErrors === 0"));
    assert.ok(e2e.includes("redactSecret("));
  });
});

describe("scripts/voice/_harness_utils bounds, WAV PCM16 & WS guards (Cycle 655)", () => {
  it("redactSecret redacts github_pat/ghs tokens and configured env secret values", () => {
    const prev = process.env.XAI_VOICE_API_KEY;
    try {
      process.env.XAI_VOICE_API_KEY = "custom_nonprefixed_voice_secret_98765";
      const sample =
        "leak=" + process.env.XAI_VOICE_API_KEY +
        " pat=" + "github_pat" + "_11ABCDE1234567890" +
        " srv=" + "ghs" + "_9876543210abcdef";
      const out = redactSecret(sample);
      assert.ok(!out.includes("custom_nonprefixed_voice_secret_98765"));
      assert.ok(!out.includes("11ABCDE1234567890"));
      assert.ok(!out.includes("9876543210abcdef"));
    } finally {
      if (prev === undefined) delete process.env.XAI_VOICE_API_KEY;
      else process.env.XAI_VOICE_API_KEY = prev;
    }
  });

  it("parseEnvSecret and loadVoiceKey reject blank or non-string varName", () => {
    assert.throws(() => parseEnvSecret("A=1", ""), TypeError);
    assert.throws(() => parseEnvSecret("A=1", "   "), TypeError);
    assert.throws(() => loadVoiceKey({ varName: "" }), TypeError);
  });

  it("pcm16ToWav and wavToPcm16 enforce sampleRate cap, PCM16 mono fmt validation, and even data length", () => {
    const pcm = Buffer.from([1, 2, 3, 4]);
    assert.throws(() => pcm16ToWav(pcm, 2_147_483_648), RangeError);
    assert.throws(() => wavToPcm16(pcm16ToWav(pcm, 24000), 0), RangeError);
    assert.throws(() => wavToPcm16("", 24000), RangeError);
    assert.throws(() => wavToPcm16(null, 24000), TypeError);

    // Reject stereo WAV (numChannels=2)
    const stereo = Buffer.from(pcm16ToWav(pcm, 24000));
    stereo.writeUInt16LE(2, 22);
    assert.throws(() => wavToPcm16(stereo), /channel count/i);

    // Reject non-PCM WAV (audioFormat=3 IEEE float)
    const ieee = Buffer.from(pcm16ToWav(pcm, 24000));
    ieee.writeUInt16LE(3, 20);
    assert.throws(() => wavToPcm16(ieee), /audio format/i);

    // Reject 8-bit WAV (bitsPerSample=8)
    const eightBit = Buffer.from(pcm16ToWav(pcm, 24000));
    eightBit.writeUInt16LE(8, 34);
    assert.throws(() => wavToPcm16(eightBit), /bit depth/i);

    // Reject odd-length data chunk
    const odd = Buffer.from(pcm16ToWav(pcm, 24000));
    odd.writeUInt32LE(3, 40);
    assert.throws(() => wavToPcm16(odd), /odd byte length/i);
  });

  it("safeWsSend handles missing send method and socket-close send errors safely", () => {
    assert.equal(safeWsSend({ readyState: 1 }, { ok: true }), false);
    assert.equal(
      safeWsSend(
        {
          readyState: 1,
          send: () => {
            throw new Error("socket closed");
          },
        },
        { ok: true },
      ),
      false,
    );
  });
});

describe("scripts/voice live-roundtrip, roundtrip & verify-integration guards (Cycle 656)", () => {
  it("mintClientSecret and synthesizePromptPcm reject blank or non-string inputs", async () => {
    await assert.rejects(() => mintClientSecret(""), TypeError);
    await assert.rejects(() => mintClientSecret("   "), TypeError);
    await assert.rejects(() => mintClientSecret(null), TypeError);
    await assert.rejects(() => synthesizePromptPcm("", "hello"), TypeError);
    await assert.rejects(() => synthesizePromptPcm("key_123", "   "), TypeError);
  });

  it("verify-integration mint, tts, stt validate inputs and captureOnlyRoundtrip skips invalid PCM", async () => {
    await assert.rejects(() => mint(""), TypeError);
    await assert.rejects(() => tts("", "hi"), TypeError);
    await assert.rejects(() => tts("key_123", "   "), TypeError);
    await assert.rejects(() => stt("", "/tmp/a.wav"), TypeError);
    await assert.rejects(() => stt("key_123", "   "), TypeError);

    const blankSecret = await captureOnlyRoundtrip("   ", Buffer.alloc(16));
    assert.equal(blankSecret.skipped, true);
    assert.equal(blankSecret.reason, "client_secret_missing");

    const emptyPcm = await captureOnlyRoundtrip("sec_123", Buffer.alloc(0));
    assert.equal(emptyPcm.skipped, true);
    assert.equal(emptyPcm.reason, "invalid_pcm");

    const nonBufPcm = await captureOnlyRoundtrip("sec_123", "not-bytes");
    assert.equal(nonBufPcm.skipped, true);
    assert.equal(nonBufPcm.reason, "invalid_pcm");
  });

  it("harness scripts enforce binary-frame guards, event caps, audio byte caps, and responseDoneCount", () => {
    const live = readFileSync(join(VOICE_DIR, "live-roundtrip.mjs"), "utf8");
    assert.ok(live.includes("if (isBinary) return;"));
    assert.ok(live.includes("metrics.imageInput.events.length < 80"));
    assert.ok(live.includes("const cancelSent = safeWsSend("));

    const rt = readFileSync(join(VOICE_DIR, "roundtrip.mjs"), "utf8");
    assert.ok(rt.includes("MAX_PCM_BYTES"));
    assert.ok(rt.includes("eventTypes.length < 80"));
    assert.ok(rt.includes("appendAudio("));

    const vi = readFileSync(join(VOICE_DIR, "verify-integration.mjs"), "utf8");
    assert.ok(vi.includes("let responseDoneCount = 0;"));
    assert.ok(vi.includes("responseDoneCount >= 2"));
    assert.ok(vi.includes("events.length < 80"));
    assert.ok(vi.includes("if (forceSent) forceAudioBytes"));
  });
});

describe("scripts/voice browser harness guards (Cycle 657)", () => {
  it("normalizeHttpBaseUrl normalizes trailing slashes, extracts origin, and rejects unsafe URLs", () => {
    assert.deepEqual(normalizeHttpBaseUrl(undefined), {
      baseUrl: "http://127.0.0.1:8091",
      origin: "http://127.0.0.1:8091",
    });
    assert.deepEqual(normalizeHttpBaseUrl("  https://voice.example.test/app///  "), {
      baseUrl: "https://voice.example.test/app",
      origin: "https://voice.example.test",
    });
    assert.throws(() => normalizeHttpBaseUrl("javascript:alert(1)"), TypeError);
    assert.throws(() => normalizeHttpBaseUrl("file:///etc/passwd"), TypeError);
    assert.throws(() => normalizeHttpBaseUrl("https://user:pass@example.test"), TypeError);
    assert.throws(() => normalizeHttpBaseUrl("not a url"), TypeError);
  });

  it("browser-roundtrip.mjs enforces URL normalization, early-fail skip, bounded logs, and context cleanup", () => {
    const src = readFileSync(join(VOICE_DIR, "browser-roundtrip.mjs"), "utf8");
    assert.ok(src.includes("normalizeHttpBaseUrl(process.env.VOICE_BASE_URL)"));
    assert.ok(src.includes("origin: ORIGIN"));
    assert.ok(src.includes("MAX_STAGES = 80"));
    assert.ok(src.includes("MAX_ERRORS = 80"));
    assert.ok(src.includes("MAX_CONSOLE = 200"));
    assert.ok(src.includes("let failedEarly = false;"));
    assert.ok(src.includes("if (!failedEarly)"));
    assert.ok(src.includes("redactSecret(t.trim())"));
    assert.ok(src.includes("await context?.close().catch(() => {})"));
  });

  it("e2e-voice-clickthrough.mjs enforces URL normalization, bounded logs, non-empty check gate, and error-delta spam checks", () => {
    const src = readFileSync(join(VOICE_DIR, "e2e-voice-clickthrough.mjs"), "utf8");
    assert.ok(src.includes("normalizeHttpBaseUrl(process.env.VOICE_BASE_URL)"));
    assert.ok(src.includes("origin: ORIGIN"));
    assert.ok(src.includes("MAX_ERRORS = 80"));
    assert.ok(src.includes("MAX_STAGES = 80"));
    assert.ok(src.includes("let totalPageErrors = 0;"));
    assert.ok(src.includes("muteErrors === 0"));
    assert.ok(src.includes("dictationErrors === 0"));
    assert.ok(src.includes("checkValues.length > 0 && checkValues.every"));
    assert.ok(src.includes("await context?.close().catch(() => {})"));
  });
});

describe("scripts/voice/_harness_utils bounds, serialization safety & control-char guards (Cycle 719)", () => {
  it("redactSecret safely coerces symbols and null-prototype objects without throwing", () => {
    assert.equal(redactSecret(Symbol("xai-1234567890")), "Symbol([REDACTED])");
    const nullProto = Object.create(null);
    assert.equal(redactSecret(nullProto), "[unstringifiable]");
    assert.equal(redactSecret(null), "");
    assert.equal(redactSecret(undefined), "");
  });

  it("parseEnvSecret and loadVoiceKey enforce varName bounds/control-chars, content size caps, and path guards", () => {
    assert.throws(() => parseEnvSecret("A=1", "A".repeat(MAX_VAR_NAME_CHARS + 1)), RangeError);
    assert.throws(() => parseEnvSecret("A=1", "XAI\nKEY"), TypeError);
    assert.throws(() => parseEnvSecret("A=1", "XAI\0KEY"), TypeError);
    assert.throws(
      () => parseEnvSecret("X".repeat(MAX_ENV_FILE_BYTES + 1), "XAI_VOICE_API_KEY"),
      RangeError,
    );
    assert.equal(parseEnvSecret("XAI_VOICE_API_KEY=bad\0val", "XAI_VOICE_API_KEY"), null);

    assert.throws(() => loadVoiceKey({ env: {}, paths: null }), TypeError);
    assert.throws(
      () => loadVoiceKey({ env: {}, paths: ["/tmp/bad\0path.env"] }),
      RangeError,
    );
    const dir = mkdtempSync(join(tmpdir(), "voice-key-test-"));
    try {
      assert.throws(() => loadVoiceKey({ env: {}, paths: [dir] }), /missing from secrets files/i);
      const huge = join(dir, "huge.env");
      writeFileSync(huge, "X".repeat(MAX_ENV_FILE_BYTES + 10));
      assert.throws(() => loadVoiceKey({ env: {}, paths: [huge] }), RangeError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("wavToPcm16 rejects NUL paths, directories, oversized buffers, and excessive chunk counts", () => {
    assert.throws(() => wavToPcm16("/tmp/bad\0.wav"), RangeError);
    const dir = mkdtempSync(join(tmpdir(), "voice-wav-test-"));
    try {
      assert.throws(() => wavToPcm16(dir), /not a regular file/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    const junkChunks = MAX_WAV_CHUNKS + 2;
    const crafted = Buffer.alloc(12 + junkChunks * 8);
    crafted.write("RIFF", 0);
    crafted.writeUInt32LE(crafted.length - 8, 4);
    crafted.write("WAVE", 8);
    for (let i = 0; i < junkChunks; i++) {
      crafted.write("JUNK", 12 + i * 8);
      crafted.writeUInt32LE(0, 12 + i * 8 + 4);
    }
    assert.throws(() => wavToPcm16(crafted), RangeError);
    assert.ok(MAX_WAV_BYTES > 28_800_000);
  });

  it("chunkPcm enforces MAX_CHUNKS cap before allocation", () => {
    const buf = Buffer.alloc(MAX_CHUNKS + 1);
    assert.throws(() => chunkPcm(buf, 1), RangeError);
  });

  it("safeWsSend returns false on circular JSON, BigInt, undefined, and oversized payloads", () => {
    const sent = [];
    const ws = { readyState: 1, send: (p) => sent.push(p) };
    const circular = {};
    circular.self = circular;
    assert.equal(safeWsSend(ws, circular), false);
    assert.equal(safeWsSend(ws, { n: 1n }), false);
    assert.equal(safeWsSend(ws, undefined), false);
    assert.equal(safeWsSend(ws, { blob: "a".repeat(MAX_WS_PAYLOAD_BYTES + 16) }), false);
    assert.equal(sent.length, 0);
    assert.equal(safeWsSend(ws, { ok: true }), true);
    assert.equal(sent.length, 1);
  });

  it("normalizeHttpBaseUrl rejects oversized URLs and ASCII control characters", () => {
    assert.throws(
      () => normalizeHttpBaseUrl("http://127.0.0.1:8091/" + "a".repeat(MAX_URL_CHARS)),
      RangeError,
    );
    assert.throws(() => normalizeHttpBaseUrl("http://127.0.0.1:8091/a\nb"), TypeError);
    assert.throws(() => normalizeHttpBaseUrl("http://127.0.0.1:8091/a\rb"), TypeError);
    assert.throws(() => normalizeHttpBaseUrl("http://127.0.0.1:8091/a\tb"), TypeError);
    assert.throws(() => normalizeHttpBaseUrl("http://127.0.0.1:8091/a\0b"), TypeError);
  });
});

describe("scripts/voice roundtrip & verify-integration control-char, file & message guards (Cycle 720)", () => {
  it("synthesizePromptPcm rejects control chars in apiKey and oversized text", async () => {
    await assert.rejects(() => synthesizePromptPcm("key\r\nInjected: 1", "hello"), TypeError);
    await assert.rejects(() => synthesizePromptPcm("key\x00bad", "hello"), TypeError);
    await assert.rejects(() => synthesizePromptPcm("valid-key", "a".repeat(5000)), RangeError);
  });

  it("verify-integration mint, tts, and stt reject control chars in API keys and oversized text", async () => {
    await assert.rejects(() => mint("key\nbad"), TypeError);
    await assert.rejects(() => tts("key\rbad", "hello"), TypeError);
    await assert.rejects(() => tts("valid-key", "a".repeat(5000)), RangeError);
    await assert.rejects(() => stt("key\tbad", "/tmp/prompt.wav"), TypeError);
  });

  it("verify-integration stt rejects NUL paths, directories, and empty WAV files before network", async () => {
    await assert.rejects(() => stt("valid-key", "/tmp/bad\0.wav"), TypeError);
    const dir = mkdtempSync(join(tmpdir(), "voice-stt-guard-"));
    try {
      await assert.rejects(() => stt("valid-key", dir), /not a regular file/i);
      const emptyWav = join(dir, "empty.wav");
      writeFileSync(emptyWav, Buffer.alloc(0));
      await assert.rejects(() => stt("valid-key", emptyWav), RangeError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("captureOnlyRoundtrip skips secrets containing ASCII control characters", async () => {
    const res = await captureOnlyRoundtrip("sec\r\nret", Buffer.alloc(4800));
    assert.equal(res.skipped, true);
    assert.equal(res.reason, "client_secret_missing");
  });

  it("roundtrip and verify-integration guard non-object JSON frames, bounded deltas, and stream errors", () => {
    const rtSrc = readFileSync(join(VOICE_DIR, "roundtrip.mjs"), "utf8");
    assert.match(rtSrc, /if \(!event \|\| typeof event !== 'object'\) return;/);
    assert.match(rtSrc, /MAX_WAV_BYTES/);
    assert.match(rtSrc, /MAX_TRANSCRIPT_CHARS/);
    assert.match(rtSrc, /MAX_DELTA_BASE64_CHARS/);

    const viSrc = readFileSync(join(VOICE_DIR, "verify-integration.mjs"), "utf8");
    assert.match(viSrc, /if \(!msg \|\| typeof msg !== 'object'\) return;/);
    assert.match(viSrc, /MAX_WAV_BYTES/);
    assert.match(viSrc, /MAX_TRANSCRIPT_CHARS/);
    assert.match(viSrc, /\.catch\(\(err\) =>/);
  });
});

describe("scripts/voice live-roundtrip, browser-roundtrip & e2e-voice-clickthrough guards (Cycle 721)", () => {
  it("live-roundtrip rejects control chars in apiKey and paths and enforces path cap", async () => {
    await assert.rejects(() => mintClientSecret("key\r\nInjected: 1"), TypeError);
    await assert.rejects(() => mintClientSecret("key\x00bad"), TypeError);
    assert.throws(() => assertValidApiKey("bad\nkey"), TypeError);
    assert.throws(() => assertValidPath("/tmp/bad\x00dir"), TypeError);
    assert.throws(() => assertValidPath("/tmp/bad\ndir"), TypeError);
    assert.throws(() => assertValidPath("/" + "a".repeat(MAX_PATH_CHARS + 1)), RangeError);
    assert.equal(assertValidPath("/workspace/voice-test"), "/workspace/voice-test");
  });

  it("live-roundtrip parseRealtimeFrame rejects oversized, non-object, array, and malformed frames and bounds type", () => {
    assert.equal(parseRealtimeFrame("not json"), null);
    assert.equal(parseRealtimeFrame("null"), null);
    assert.equal(parseRealtimeFrame("123"), null);
    assert.equal(parseRealtimeFrame('["array"]'), null);
    assert.equal(parseRealtimeFrame(Buffer.alloc(MAX_WS_MESSAGE_BYTES + 1, 0x20)), null);
    const longType = "x".repeat(MAX_EVENT_TYPE_CHARS + 50);
    const parsed = parseRealtimeFrame(JSON.stringify({ type: longType, transcript: "hi" }));
    assert.ok(parsed);
    assert.equal(parsed.type.length, MAX_EVENT_TYPE_CHARS);
    assert.equal(parsed.msg.transcript, "hi");
    const nonStringType = parseRealtimeFrame(JSON.stringify({ type: 42 }));
    assert.ok(nonStringType);
    assert.equal(nonStringType.type, "");
  });

  it("browser-roundtrip assertSafePath and boundText reject control chars/oversized paths and bound redacted text", () => {
    assert.throws(() => brAssertSafePath(""), TypeError);
    assert.throws(() => brAssertSafePath("/tmp/out\x00.json"), TypeError);
    assert.throws(() => brAssertSafePath("/tmp/out\n.json"), TypeError);
    assert.throws(() => brAssertSafePath("/" + "b".repeat(MAX_PATH_CHARS + 1)), RangeError);
    const longRedacted = brBoundText("Bearer secret_token_abc123 " + "z".repeat(BR_MAX_TEXT_CHARS + 100));
    assert.equal(longRedacted.length, BR_MAX_TEXT_CHARS);
    assert.ok(longRedacted.startsWith("Bearer [REDACTED] "));
  });

  it("e2e-voice-clickthrough assertSafePath and boundText reject control chars/oversized paths and bound redacted text", () => {
    assert.throws(() => e2eAssertSafePath(""), TypeError);
    assert.throws(() => e2eAssertSafePath("/tmp/e2e\x00.json"), TypeError);
    assert.throws(() => e2eAssertSafePath("/tmp/e2e\r.json"), TypeError);
    assert.throws(() => e2eAssertSafePath("/" + "c".repeat(MAX_PATH_CHARS + 1)), RangeError);
    const longRedacted = e2eBoundText("xai-1234567890abcdef " + "q".repeat(E2E_MAX_TEXT_CHARS + 100));
    assert.equal(longRedacted.length, E2E_MAX_TEXT_CHARS);
    assert.ok(longRedacted.startsWith("[REDACTED] "));
  });

  it("live-roundtrip, browser-roundtrip, and e2e-voice-clickthrough enforce transcript/path/file/cleanup guards", () => {
    const liveSrc = readFileSync(join(VOICE_DIR, "live-roundtrip.mjs"), "utf8");
    assert.ok(liveSrc.includes("parseRealtimeFrame(data)"));
    assert.ok(liveSrc.includes("MAX_TRANSCRIPT_CHARS"));
    assert.ok(liveSrc.includes("MAX_ERROR_TEXT_CHARS"));

    const brSrc = readFileSync(join(VOICE_DIR, "browser-roundtrip.mjs"), "utf8");
    assert.ok(brSrc.includes("assertSafePath(OUT"));
    assert.ok(brSrc.includes("assertSafePath(CHROME"));
    assert.ok(brSrc.includes("await page?.close().catch(() => {})"));

    const e2eSrc = readFileSync(join(VOICE_DIR, "e2e-voice-clickthrough.mjs"), "utf8");
    assert.ok(e2eSrc.includes("assertSafePath(WAV"));
    assert.ok(e2eSrc.includes("isRegularFile(WAV)"));
    assert.ok(e2eSrc.includes("await page?.close().catch(() => {})"));
  });
});

describe("scripts/voice harness edge-case hardening (Cycle 743)", () => {
  it("parseEnvSecret and loadVoiceKey reject non-string content, string paths, control-char secrets, and oversized paths", () => {
    assert.throws(() => parseEnvSecret(Symbol("x")), TypeError);
    assert.throws(() => parseEnvSecret(Object.create(null)), TypeError);
    assert.equal(parseEnvSecret("XAI_VOICE_API_KEY=bad\x1bval"), null);
    assert.equal(parseEnvSecret("XAI_VOICE_API_KEY=bad\x7fval"), null);
    assert.throws(() => loadVoiceKey({ env: {}, paths: "/tmp/single.env" }), TypeError);
    assert.throws(
      () => loadVoiceKey({ env: { XAI_VOICE_API_KEY: "bad\x1bkey" }, paths: [] }),
      /missing from secrets files/i,
    );
    assert.throws(
      () => loadVoiceKey({ env: {}, paths: ["/tmp/bad\npath.env"] }),
      RangeError,
    );
    assert.throws(
      () => loadVoiceKey({ env: {}, paths: ["/" + "a".repeat(HARNESS_MAX_PATH_CHARS + 1)] }),
      RangeError,
    );
  });

  it("wavToPcm16 rejects control-char/oversized paths and WAVs missing fmt chunk", () => {
    assert.throws(() => wavToPcm16("/tmp/bad\n.wav"), RangeError);
    assert.throws(
      () => wavToPcm16("/" + "a".repeat(HARNESS_MAX_PATH_CHARS + 1)),
      RangeError,
    );
    // Minimal RIFF/WAVE with data chunk only (no fmt chunk)
    const noFmt = Buffer.alloc(12 + 8 + 4);
    noFmt.write("RIFF", 0);
    noFmt.writeUInt32LE(noFmt.length - 8, 4);
    noFmt.write("WAVE", 8);
    noFmt.write("data", 12);
    noFmt.writeUInt32LE(4, 16);
    assert.throws(() => wavToPcm16(noFmt), /missing fmt chunk/i);
  });

  it("normalizeHttpBaseUrl rejects non-string rawUrl and query/hash components", () => {
    assert.throws(() => normalizeHttpBaseUrl(123), TypeError);
    assert.throws(() => normalizeHttpBaseUrl({}), TypeError);
    assert.throws(() => normalizeHttpBaseUrl("http://127.0.0.1:8091/?a=1"), TypeError);
    assert.throws(() => normalizeHttpBaseUrl("http://127.0.0.1:8091/#frag"), TypeError);
  });

  it("roundtrip, verify-integration, and live-roundtrip cap API key length and validate output/WAV paths", async () => {
    const hugeKey = "x".repeat(MAX_API_KEY_CHARS + 1);
    await assert.rejects(() => synthesizePromptPcm(hugeKey, "hello"), RangeError);
    await assert.rejects(() => mint(hugeKey), RangeError);
    await assert.rejects(() => tts(hugeKey, "hello"), RangeError);
    await assert.rejects(() => stt(hugeKey, "/tmp/x.wav"), RangeError);
    await assert.rejects(() => stt("valid-key", "/tmp/bad\n.wav"), TypeError);
    await assert.rejects(
      () => stt("valid-key", "/" + "a".repeat(HARNESS_MAX_PATH_CHARS + 1)),
      RangeError,
    );
    assert.throws(() => assertValidApiKey(hugeKey), RangeError);
    assert.throws(() => assertSafeOutDir("/tmp/bad\ndir"), TypeError);
    assert.throws(() => assertSafeOutDir("/" + "a".repeat(HARNESS_MAX_PATH_CHARS + 1)), RangeError);
    assert.throws(() => viAssertSafePath("/tmp/bad\x1bdir"), TypeError);
    assert.throws(() => viAssertSafePath("/" + "a".repeat(HARNESS_MAX_PATH_CHARS + 1)), RangeError);
  });

  it("live-roundtrip parseRealtimeFrame handles Uint8Array/ArrayBuffer and safely rejects Symbol/null-proto", () => {
    const encoded = new TextEncoder().encode(JSON.stringify({ type: "session.created" }));
    assert.equal(parseRealtimeFrame(encoded)?.type, "session.created");
    assert.equal(parseRealtimeFrame(encoded.buffer)?.type, "session.created");
    assert.equal(parseRealtimeFrame(Symbol("frame")), null);
    assert.equal(parseRealtimeFrame(Object.create(null)), null);
    assert.equal(parseRealtimeFrame(null), null);
    assert.equal(parseRealtimeFrame(undefined), null);
    assert.equal(parseRealtimeFrame(42), null);
  });

  it("browser-roundtrip and e2e-voice-clickthrough boundText guard invalid max and isRegularFile handles non-files", () => {
    assert.equal(brBoundText("hello", 0), "");
    assert.equal(brBoundText("hello", -1), "hello");
    assert.equal(brBoundText("hello", Number.NaN), "hello");
    assert.equal(e2eBoundText("hello", 0), "");
    assert.equal(e2eBoundText("hello", -5), "hello");
    assert.equal(e2eBoundText("hello", 1.5), "hello");

    const dir = mkdtempSync(join(tmpdir(), "vs-e2e-file-"));
    try {
      const f = join(dir, "sample.wav");
      writeFileSync(f, "data");
      assert.equal(e2eIsRegularFile(f), true);
      assert.equal(e2eIsRegularFile(dir), false);
      assert.equal(e2eIsRegularFile(join(dir, "missing.wav")), false);
      assert.equal(e2eIsRegularFile(null), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
