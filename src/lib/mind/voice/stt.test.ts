import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MAX_VOICE_TRANSCRIPT_CHARS } from "./limits.ts";
import { MAX_STT_API_KEY_CHARS, STT_MODEL, STT_URL, transcribeWavBytes } from "./stt.ts";

describe("stt", () => {
  it("refuses without a key or bytes", async () => {
    const noKey = await transcribeWavBytes({ bytes: new Uint8Array([1]), apiKey: "" });
    assert.equal(noKey.ok, false);
    const blankKey = await transcribeWavBytes({ bytes: new Uint8Array([1]), apiKey: "   \n  " });
    assert.equal(blankKey.ok, false);
    const empty = await transcribeWavBytes({ bytes: new Uint8Array(), apiKey: "k" });
    assert.equal(empty.ok, false);
    const badBytes = await transcribeWavBytes({ bytes: null as unknown as Uint8Array, apiKey: "k" });
    assert.equal(badBytes.ok, false);
  });

  it("posts multipart audio to /v1/stt and returns text", async () => {
    let seenUrl = "";
    let seenAuth = "";
    let seenModel = "";
    const result = await transcribeWavBytes({
      bytes: new Uint8Array([1, 2, 3, 4]),
      apiKey: "  test-key  ",
      mime: "audio/webm",
      filename: "clip.webm",
      fetchImpl: async (url, init) => {
        seenUrl = String(url);
        const headers = init?.headers as Record<string, string>;
        seenAuth = headers.Authorization;
        const body = init?.body as FormData;
        seenModel = String(body.get("model"));
        return new Response(JSON.stringify({ text: " hello world ", duration: 1.2 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    assert.equal(seenUrl, STT_URL);
    assert.equal(seenAuth, "Bearer test-key");
    assert.equal(seenModel, STT_MODEL);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.text, "hello world");
      assert.equal(result.duration, 1.2);
    }
  });

  it("falls back unsafe mime and sanitises path filenames before upload", async () => {
    let seenName = "";
    let seenType = "";
    await transcribeWavBytes({
      bytes: new Uint8Array([1, 2, 3, 4]),
      apiKey: "test-key",
      mime: "text/html",
      filename: "../../etc/passwd",
      fetchImpl: async (_url, init) => {
        const body = init?.body as FormData;
        const file = body.get("file") as File;
        seenName = file.name;
        seenType = file.type;
        return new Response(JSON.stringify({ text: "ok" }), { status: 200 });
      },
    });
    assert.equal(seenType, "audio/wav");
    assert.equal(seenName.includes("/"), false);
    assert.equal(seenName.includes(".."), false);
  });

  it("rejects null/array/non-string text JSON payloads and control-only text without throwing", async () => {
    for (const raw of ["null", "[]", JSON.stringify({ text: 123 }), JSON.stringify({ text: "\u0000\u202e\u0007" })]) {
      const result = await transcribeWavBytes({
        bytes: new Uint8Array([1, 2]),
        apiKey: "test-key",
        fetchImpl: async () => new Response(raw, { status: 200, headers: { "content-type": "application/json" } }),
      });
      assert.equal(result.ok, false);
    }
  });

  it("normalizes non-finite/negative duration and invalid timeoutMs safely", async () => {
    const result = await transcribeWavBytes({
      bytes: new Uint8Array([1, 2]),
      apiKey: "test-key",
      timeoutMs: Number.NaN,
      fetchImpl: async () =>
        new Response(JSON.stringify({ text: "hi\u202e there", duration: -3 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.text, "hi there");
      assert.equal(result.duration, null);
    }
  });
  it("rejects CRLF/control apiKeys before calling fetchImpl and clamps oversized/sub-ms timeoutMs", async () => {
    let called = false;
    const badKey = await transcribeWavBytes({
      bytes: new Uint8Array([1, 2]),
      apiKey: "test-key\r\nX-Evil: 1",
      fetchImpl: async () => {
        called = true;
        return new Response();
      },
    });
    assert.equal(badKey.ok, false);
    assert.equal(called, false);
    if (!badKey.ok) assert.match(badKey.error, /No speech key/);

    for (const timeoutMs of [0.5, 1e15]) {
      const ok = await transcribeWavBytes({
        bytes: new Uint8Array([1, 2]),
        apiKey: "test-key",
        timeoutMs,
        fetchImpl: async (_url, init) => {
          assert.equal(init?.signal?.aborted, false);
          return new Response(JSON.stringify({ text: "clamped ok" }), { status: 200 });
        },
      });
      assert.equal(ok.ok, true);
    }
  });

  it("cancels unread response body on non-OK HTTP status", async () => {
    let cancelled = false;
    const fakeResponse = {
      ok: false,
      status: 503,
      body: {
        cancel() {
          cancelled = true;
          return Promise.resolve();
        },
      },
    } as unknown as Response;
    const res = await transcribeWavBytes({
      bytes: new Uint8Array([1, 2, 3, 4]),
      apiKey: "xai-test-key",
      fetchImpl: (async () => fakeResponse) as unknown as typeof fetch,
    });
    assert.equal(res.ok, false);
    assert.equal(cancelled, true);
  });

  it("rejects non-ASCII/space apiKeys, oversized bytes, non-function fetchImpl, and nullish/sync-throwing cancel responses", async () => {
    let called = false;
    const badKey = await transcribeWavBytes({
      bytes: new Uint8Array([1, 2]),
      apiKey: "xai-key-\u2014-unicode",
      fetchImpl: async () => {
        called = true;
        return new Response();
      },
    });
    assert.equal(badKey.ok, false);
    assert.equal(called, false);

    const spaceKey = await transcribeWavBytes({
      bytes: new Uint8Array([1, 2]),
      apiKey: "xai key with space",
      fetchImpl: async () => {
        called = true;
        return new Response();
      },
    });
    assert.equal(spaceKey.ok, false);
    assert.equal(called, false);

    const oversized = await transcribeWavBytes({
      bytes: new Uint8Array(4_000_001),
      apiKey: "xai-test-key",
      fetchImpl: async () => {
        called = true;
        return new Response();
      },
    });
    assert.equal(oversized.ok, false);
    assert.equal(called, false);
    if (!oversized.ok) assert.match(oversized.error, /too large/i);

    const badFetch = await transcribeWavBytes({
      bytes: new Uint8Array([1, 2]),
      apiKey: "xai-test-key",
      fetchImpl: "not-a-fn" as unknown as typeof fetch,
    });
    assert.equal(badFetch.ok, false);

    const nullResp = await transcribeWavBytes({
      bytes: new Uint8Array([1, 2]),
      apiKey: "xai-test-key",
      fetchImpl: (async () => null) as unknown as typeof fetch,
    });
    assert.equal(nullResp.ok, false);

    const syncThrowCancel = await transcribeWavBytes({
      bytes: new Uint8Array([1, 2]),
      apiKey: "xai-test-key",
      fetchImpl: (async () => ({
        ok: false,
        status: 502,
        body: {
          cancel() {
            throw new Error("sync cancel boom");
          },
        },
      })) as unknown as typeof fetch,
    });
    assert.equal(syncThrowCancel.ok, false);
    if (!syncThrowCancel.ok) assert.match(syncThrowCancel.error, /502/);
  });

  it("single-reads hostile/flipping input, response, and payload getters and returns frozen results (cycle 704)", async () => {
    let bodyReads = 0;
    const bodyObj = { cancel() {} };
    const hostileResp = await transcribeWavBytes({
      bytes: new Uint8Array([1, 2, 3]),
      apiKey: "xai-test-key",
      fetchImpl: (async () => ({
        get ok() {
          throw new Error("hostile ok");
        },
        get body() {
          bodyReads += 1;
          return bodyObj;
        },
      })) as unknown as typeof fetch,
    });
    assert.equal(hostileResp.ok, false);
    assert.equal(Object.isFrozen(hostileResp), true);
    assert.equal(bodyReads, 1);

    let bytesReads = 0;
    let textReads = 0;
    let durationReads = 0;
    const audio = new Uint8Array([7, 8, 9]);
    const okRes = await transcribeWavBytes({
      apiKey: "xai-test-key",
      get bytes() {
        bytesReads += 1;
        return bytesReads === 1 ? audio : new Uint8Array(0);
      },
      fetchImpl: (async () => ({
        ok: true,
        status: 200,
        async json() {
          return {
            get text() {
              textReads += 1;
              return textReads === 1 ? "transcribed ok" : "";
            },
            get duration() {
              durationReads += 1;
              return durationReads === 1 ? 1.25 : Number.NaN;
            },
          };
        },
      })) as unknown as typeof fetch,
    });
    assert.equal(okRes.ok, true);
    assert.equal(Object.isFrozen(okRes), true);
    assert.equal(bytesReads, 1);
    assert.equal(textReads, 1);
    assert.equal(durationReads, 1);
    if (okRes.ok) {
      assert.equal(okRes.text, "transcribed ok");
      assert.equal(okRes.duration, 1.25);
    }
  });

  it("bounds oversized apiKey and transcript payloads without splitting surrogates and rejects non-boolean response.ok (cycle 756)", async () => {
    const hugeKey = await transcribeWavBytes({
      bytes: new Uint8Array([1, 2, 3]),
      apiKey: "k".repeat(MAX_STT_API_KEY_CHARS + 1),
      fetchImpl: (async () => {
        throw new Error("should not fetch with oversized apiKey");
      }) as unknown as typeof fetch,
    });
    assert.equal(hugeKey.ok, false);
    assert.equal(Object.isFrozen(hugeKey), true);

    const nonBoolOk = await transcribeWavBytes({
      bytes: new Uint8Array([1, 2, 3]),
      apiKey: "xai-test-key",
      fetchImpl: (async () => ({
        ok: "yes",
        status: 200,
        async json() {
          return { text: "should not be trusted" };
        },
      })) as unknown as typeof fetch,
    });
    assert.equal(nonBoolOk.ok, false);
    assert.equal(Object.isFrozen(nonBoolOk), true);

    const hugeTranscript = "a".repeat(MAX_VOICE_TRANSCRIPT_CHARS - 1) + "😀" + "b".repeat(500);
    const clamped = await transcribeWavBytes({
      bytes: new Uint8Array([1, 2, 3]),
      apiKey: "xai-test-key",
      fetchImpl: (async () => ({
        ok: true,
        status: 200,
        async json() {
          return { text: hugeTranscript, duration: 2.5 };
        },
      })) as unknown as typeof fetch,
    });
    assert.equal(clamped.ok, true);
    assert.equal(Object.isFrozen(clamped), true);
    if (clamped.ok) {
      assert.ok(clamped.text.length <= MAX_VOICE_TRANSCRIPT_CHARS);
      assert.equal(clamped.text.endsWith("\uD83D"), false);
      assert.equal(clamped.text, "a".repeat(MAX_VOICE_TRANSCRIPT_CHARS - 1));
    }
  });
});
