import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  decodeWavPcm,
  dictationTranscriptForTestAudio,
  expectedTranscriptForTestAudio,
  fetchVoiceTestAudioBlob,
  readVoiceTestAudioParam,
  resampleLinear,
  resolveVoiceTestAudioUrl,
  synthesizeTone,
  MAX_TEST_AUDIO_PARAM_CHARS,
  MAX_TEST_AUDIO_SEARCH_CHARS,
} from "./test-audio.ts";

describe("voice test audio", () => {
  it("only resolves in dev and maps hello/tone", () => {
    assert.equal(readVoiceTestAudioParam("?voiceTestAudio=hello", false), null);
    assert.equal(readVoiceTestAudioParam("?voiceTestAudio=hello", true), "hello");
    assert.equal(resolveVoiceTestAudioUrl("hello"), "/voice-test/hello.wav");
    assert.equal(resolveVoiceTestAudioUrl("tone"), "tone:440");
    assert.ok(synthesizeTone(24000, 0.2).length > 100);
  });

  it("maps dictation insert transcript for hello test audio", () => {
    assert.equal(dictationTranscriptForTestAudio("hello"), "hello");
    assert.equal(dictationTranscriptForTestAudio("question"), "What time is it?");
    assert.equal(dictationTranscriptForTestAudio(null), null);
    assert.equal(expectedTranscriptForTestAudio(123 as unknown as string), null);
  });

  it("hardens malformed URLs, WAV headers, tone bounds, resample rates, and fetch inputs", async () => {
    assert.equal(readVoiceTestAudioParam(123 as unknown as string, true), null);
    assert.equal(resolveVoiceTestAudioUrl("  hello  "), "/voice-test/hello.wav");
    assert.equal(resolveVoiceTestAudioUrl(""), "");
    assert.equal(resolveVoiceTestAudioUrl("../secret.wav"), "");
    assert.equal(resolveVoiceTestAudioUrl("javascript:alert(1)"), "");
    assert.equal(resolveVoiceTestAudioUrl("data:audio/wav;base64,AA=="), "");

    // Non-ArrayBuffer and RIFF-non-WAVE rejected cleanly
    assert.throws(() => decodeWavPcm(null as unknown as ArrayBuffer), /Invalid WAV buffer/);
    const aviBuf = new ArrayBuffer(48);
    const aviBytes = new Uint8Array(aviBuf);
    aviBytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
    aviBytes.set([0x41, 0x56, 0x49, 0x20], 8); // AVI
    assert.throws(() => decodeWavPcm(aviBuf), /Not a RIFF WAV/);

    // Non-finite / negative / zero inputs for synthesizeTone and resampleLinear
    assert.equal(synthesizeTone(24000, -1).length, 0);
    assert.equal(synthesizeTone(24000, Number.NaN).length, 0);
    assert.equal(synthesizeTone(Number.NaN, 0.01, Number.NaN).length, 240);
    assert.equal(resampleLinear(new Float32Array([0.5, -0.5]), 0, 24000).length, 0);
    assert.equal(resampleLinear(new Float32Array([0.5, -0.5]), 24000, -16000).length, 0);
    assert.equal(resampleLinear(new Float32Array(0), 24000, 16000).length, 0);
    const resampled = resampleLinear(new Float32Array([Number.NaN, 0.5, Number.POSITIVE_INFINITY, 0.5]), 24000, 12000);
    assert.equal(resampled.length, 2);
    assert.ok(Number.isFinite(resampled[0]) && Number.isFinite(resampled[1]));

    // fetchVoiceTestAudioBlob guards bad raw / traversal / bad fetchImpl
    assert.equal(await fetchVoiceTestAudioBlob("../bad.wav"), null);
    assert.equal(await fetchVoiceTestAudioBlob("hello", null as unknown as typeof fetch), null);

    // Protocol-relative, backslash, and control-char URLs rejected
    assert.equal(resolveVoiceTestAudioUrl("//evil.example/a.wav"), "");
    assert.equal(resolveVoiceTestAudioUrl("foo\\bar.wav"), "");
    assert.equal(resolveVoiceTestAudioUrl("hello\u0000.wav"), "");

    // Non-PCM WAV (audioFormat=3 IEEE float) and missing-fmt WAV rejected
    const floatWav = new ArrayBuffer(44);
    const fv = new DataView(floatWav);
    new Uint8Array(floatWav).set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
    fv.setUint32(4, 36, true);
    new Uint8Array(floatWav).set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
    new Uint8Array(floatWav).set([0x66, 0x6d, 0x74, 0x20], 12); // fmt
    fv.setUint32(16, 16, true);
    fv.setUint16(20, 3, true); // IEEE float, not PCM (1)
    fv.setUint16(22, 1, true);
    fv.setUint32(24, 24000, true);
    fv.setUint16(34, 16, true);
    new Uint8Array(floatWav).set([0x64, 0x61, 0x74, 0x61], 36); // data
    fv.setUint32(40, 0, true);
    assert.throws(() => decodeWavPcm(floatWav), /Unsupported WAV audio format 3/);

    const noFmtWav = new ArrayBuffer(44);
    new Uint8Array(noFmtWav).set([0x52, 0x49, 0x46, 0x46], 0);
    new Uint8Array(noFmtWav).set([0x57, 0x41, 0x56, 0x45], 8);
    new Uint8Array(noFmtWav).set([0x64, 0x61, 0x74, 0x61], 12);
    assert.throws(() => decodeWavPcm(noFmtWav), /WAV missing fmt chunk/);

    // Extreme resample expansion capped against OOM
    assert.equal(resampleLinear(new Float32Array([0.1, 0.2]), 1, 1e9).length, 0);
  });

  it("cancels response body on non-OK test audio fetch", async () => {
    let cancelled = false;
    const result = await fetchVoiceTestAudioBlob("hello", async () =>
      ({
        ok: false,
        status: 404,
        body: {
          cancel: async () => {
            cancelled = true;
          },
        },
      }) as unknown as Response,
    );
    assert.equal(result, null);
    assert.equal(cancelled, true);
  });

  it("short-circuits pre-aborted signal, cancels body on mid-body abort, and enforces timeout (cycle 625)", async () => {
    // 1. Pre-aborted signal never invokes fetchImpl
    let fetchCalls = 0;
    const pre = new AbortController();
    pre.abort();
    const preRes = await fetchVoiceTestAudioBlob(
      "hello",
      async () => {
        fetchCalls += 1;
        throw new Error("should not be called");
      },
      { signal: pre.signal },
    );
    assert.equal(preRes, null);
    assert.equal(fetchCalls, 0);

    // 2. Mid-body abort cancels response.body and returns null
    const mid = new AbortController();
    let bodyCancelled = false;
    const midRes = await fetchVoiceTestAudioBlob(
      "hello",
      async () =>
        ({
          ok: true,
          status: 200,
          body: {
            cancel: async () => {
              bodyCancelled = true;
            },
          },
          arrayBuffer: async () => {
            mid.abort();
            return new ArrayBuffer(128);
          },
        }) as unknown as Response,
      { signal: mid.signal },
    );
    assert.equal(midRes, null);
    assert.equal(bodyCancelled, true);

    // 3. Timeout aborts stalled fetchImpl and returns null cleanly
    let sawTimeoutAbort = false;
    const timeoutRes = await fetchVoiceTestAudioBlob(
      "hello",
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            sawTimeoutAbort = true;
            reject(init.signal?.reason ?? new Error("aborted"));
          });
        }),
      { timeoutMs: 25 },
    );
    assert.equal(timeoutRes, null);
    assert.equal(sawTimeoutAbort, true);
  });

  it("hardens strict isDev, arbitrary URI schemes, same-rate NaN sanitize, bidi transcript stems, and hostile signal/buffer (cycle 671)", async () => {
    assert.equal(readVoiceTestAudioParam("?voiceTestAudio=hello", "false" as unknown as boolean), null);
    assert.equal(resolveVoiceTestAudioUrl("vbscript:alert(1)"), "");
    assert.equal(resolveVoiceTestAudioUrl("file:///etc/passwd"), "");
    assert.equal(resolveVoiceTestAudioUrl("foo/%2e%2e/secret.wav"), "");

    const sameRate = resampleLinear(new Float32Array([Number.NaN, 0.25, Number.POSITIVE_INFINITY]), 24000, 24000);
    assert.deepEqual(Array.from(sameRate), [0, 0.25, 0]);

    assert.equal(expectedTranscriptForTestAudio("dir\\clip\u202e.wav"), "clip");

    const hostileSignal = Object.defineProperty({}, "aborted", {
      get() {
        throw new Error("boom");
      },
    });
    assert.equal(
      await fetchVoiceTestAudioBlob("hello", async () => {
        throw new Error("should not call fetch");
      }, { signal: hostileSignal as unknown as AbortSignal }),
      null,
    );

    const badBufRes = await fetchVoiceTestAudioBlob("hello", async () =>
      ({
        ok: true,
        status: 200,
        arrayBuffer: async () => "not-an-arraybuffer" as unknown as ArrayBuffer,
      }) as unknown as Response,
    );
    assert.equal(badBufRes, null);
  });

  it("bounds WAV chunk scans, single-reads response body cancel, and freezes decoded/fetched results (cycle 705)", async () => {
    // 1026 empty JUNK chunks before fmt/data must stop at MAX_WAV_CHUNKS=1024 and throw missing fmt
    const junkChunks = 1026;
    const buf = new ArrayBuffer(12 + junkChunks * 8);
    const v = new DataView(buf);
    v.setUint32(0, 0x52494646, false); // RIFF
    v.setUint32(4, buf.byteLength - 8, true);
    v.setUint32(8, 0x57415645, false); // WAVE
    for (let i = 0; i < junkChunks; i++) {
      v.setUint32(12 + i * 8, 0x4a554e4b, false); // JUNK
      v.setUint32(12 + i * 8 + 4, 0, true);
    }
    assert.throws(() => decodeWavPcm(buf), /missing fmt/i);

    // Valid minimal 16-bit mono WAV returns frozen result
    const valid = new ArrayBuffer(48);
    const vv = new DataView(valid);
    vv.setUint32(0, 0x52494646, false);
    vv.setUint32(4, 40, true);
    vv.setUint32(8, 0x57415645, false);
    vv.setUint32(12, 0x666d7420, false); // fmt
    vv.setUint32(16, 16, true);
    vv.setUint16(20, 1, true); // PCM
    vv.setUint16(22, 1, true); // mono
    vv.setUint32(24, 16000, true);
    vv.setUint32(28, 32000, true);
    vv.setUint16(32, 2, true);
    vv.setUint16(34, 16, true);
    vv.setUint32(36, 0x64617461, false); // data
    vv.setUint32(40, 4, true);
    vv.setInt16(44, 16384, true);
    vv.setInt16(46, -16384, true);
    const decoded = decodeWavPcm(valid);
    assert.equal(Object.isFrozen(decoded), true);
    assert.equal(decoded.sampleRate, 16000);
    assert.equal(decoded.samples.length, 2);

    // Hostile response.ok + single-read response.body cancel
    let bodyReads = 0;
    const hostileResp = {} as Response;
    Object.defineProperty(hostileResp, "ok", {
      get() {
        throw new Error("hostile ok");
      },
    });
    Object.defineProperty(hostileResp, "body", {
      get() {
        bodyReads += 1;
        return {
          cancel() {
            throw new Error("sync cancel boom");
          },
        };
      },
    });
    assert.equal(
      await fetchVoiceTestAudioBlob("hello", (async () => hostileResp) as typeof fetch),
      null,
    );
    assert.equal(bodyReads, 1);

    // Valid fetch returns frozen snapshot
    const fetched = await fetchVoiceTestAudioBlob("hello", (async () =>
      ({
        ok: true,
        status: 200,
        arrayBuffer: async () => new ArrayBuffer(128),
      }) as unknown as Response) as typeof fetch);
    assert.ok(fetched);
    assert.equal(Object.isFrozen(fetched), true);
  });

  it("bounds search/param lengths before parsing and requires boolean signal.aborted (cycle 759)", async () => {
    const hugeSearch = "?voiceTestAudio=hello&pad=" + "a".repeat(MAX_TEST_AUDIO_SEARCH_CHARS);
    assert.equal(readVoiceTestAudioParam(hugeSearch, true), null);

    const hugeParam = "a".repeat(MAX_TEST_AUDIO_PARAM_CHARS + 1);
    assert.equal(readVoiceTestAudioParam(`?voiceTestAudio=${hugeParam}`, true), null);
    assert.equal(resolveVoiceTestAudioUrl(hugeParam), "");
    assert.equal(expectedTranscriptForTestAudio(hugeParam), null);

    let fetchCalls = 0;
    const countingFetch = (async () => {
      fetchCalls += 1;
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => new ArrayBuffer(128),
      } as unknown as Response;
    }) as typeof fetch;

    assert.equal(await fetchVoiceTestAudioBlob(hugeParam, countingFetch), null);
    assert.equal(fetchCalls, 0);

    // Non-boolean truthy aborted ("no") must not falsely abort fetch
    const nonBoolSignal = {
      aborted: "no",
      addEventListener() {},
      removeEventListener() {},
    } as unknown as AbortSignal;
    const res = await fetchVoiceTestAudioBlob("hello", countingFetch, { signal: nonBoolSignal });
    assert.ok(res);
    assert.equal(fetchCalls, 1);
  });
});
