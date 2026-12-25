import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { STT_MODEL, STT_URL, transcribeWavBytes } from "./stt.ts";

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
});
