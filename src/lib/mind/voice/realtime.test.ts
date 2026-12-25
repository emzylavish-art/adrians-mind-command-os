import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { browserWsProtocols, mintRealtimeClientSecret, realtimeWsUrl, transcribeWithXai } from "./realtime.ts";

describe("realtime voice helpers", () => {
  it("refuses to mint a client secret without XAI_API_KEY or with whitespace-only key", async () => {
    for (const apiKey of [undefined, "", "   "]) {
      const result = await mintRealtimeClientSecret({
        apiKey,
        fetch: (async () => {
          throw new Error("should not fetch");
        }) as typeof fetch,
      });
      assert.equal(result.ok, false);
      if (!result.ok) assert.match(result.error, /XAI_API_KEY/);
    }
  });

  it("returns the documented websocket url and browser subprotocol prefix and guards blank inputs", () => {
    assert.equal(realtimeWsUrl(), "wss://api.x.ai/v1/realtime?model=grok-voice-latest");
    assert.equal(realtimeWsUrl("   "), "wss://api.x.ai/v1/realtime?model=grok-voice-latest");
    assert.deepEqual(browserWsProtocols("tok"), ["xai-client-secret.tok"]);
    assert.deepEqual(browserWsProtocols("   "), []);
    assert.deepEqual(browserWsProtocols("  tok\u202E  "), ["xai-client-secret.tok"]);
  });

  it("refuses provider STT without a key or with empty audio bytes", async () => {
    const noKey = await transcribeWithXai({
      apiKey: undefined,
      fetch: (async () => new Response()) as typeof fetch,
      bytes: new ArrayBuffer(0),
    });
    assert.equal(noKey.ok, false);
    if (!noKey.ok) assert.match(noKey.error, /fallback/i);

    const emptyAudio = await transcribeWithXai({
      apiKey: "test-key-not-for-production",
      fetch: (async () => {
        throw new Error("should not fetch");
      }) as typeof fetch,
      bytes: new ArrayBuffer(0),
    });
    assert.equal(emptyAudio.ok, false);
    if (!emptyAudio.ok) assert.match(emptyAudio.error, /No audio was recorded/);
  });

  it("mints from a mocked endpoint, clamps expiresSeconds, and normalizes malformed payloads", async () => {
    let seenSeconds: number | undefined;
    const result = await mintRealtimeClientSecret({
      apiKey: "  test-key-not-for-production  ",
      expiresSeconds: Number.NaN,
      timeoutMs: -5,
      fetch: (async (_url, init) => {
        const auth = String((init?.headers as Record<string, string>)?.Authorization ?? "");
        assert.equal(auth, "Bearer test-key-not-for-production");
        const parsed = JSON.parse(String(init?.body ?? "{}")) as { expires_after?: { seconds?: number } };
        seenSeconds = parsed.expires_after?.seconds;
        return new Response(JSON.stringify({ value: "  xai-realtime-client-secret-test  ", expires_at: -10 }), {
          status: 200,
        });
      }) as typeof fetch,
    });
    assert.equal(seenSeconds, 300);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.value, "xai-realtime-client-secret-test");
      assert.equal(result.expiresAt, 0);
    }

    for (const body of ["null", "[]", '{"value":123}', '{"value":"   "}']) {
      const bad = await mintRealtimeClientSecret({
        apiKey: "test-key-not-for-production",
        fetch: (async () => new Response(body, { status: 200 })) as typeof fetch,
      });
      assert.equal(bad.ok, false);
    }
  });

  it("strips control chars from provider STT text and rejects null/array/control-only payloads", async () => {
    const okRes = await transcribeWithXai({
      apiKey: "test-key-not-for-production",
      bytes: new Uint8Array([1, 2, 3, 4]).buffer,
      filename: "../evil\x00name.webm",
      timeoutMs: Number.POSITIVE_INFINITY,
      fetch: (async () => new Response(JSON.stringify({ text: "  hello\u202E world\x07  " }), { status: 200 })) as typeof fetch,
    });
    assert.equal(okRes.ok, true);
    if (okRes.ok) assert.equal(okRes.text, "hello world");

    for (const body of ["null", "[]", '{"text":"\u202E\x00   "}', '{"text":42}']) {
      const bad = await transcribeWithXai({
        apiKey: "test-key-not-for-production",
        bytes: new Uint8Array([1, 2, 3, 4]).buffer,
        fetch: (async () => new Response(body, { status: 200 })) as typeof fetch,
      });
      assert.equal(bad.ok, false);
    }
  });
  it("rejects CRLF/control apiKeys before fetch, clamps extreme timeoutMs, and guards invalid WS subprotocol tokens", async () => {
    let fetchCalls = 0;
    const badMint = await mintRealtimeClientSecret({
      apiKey: "key\r\nX-Injected: 1",
      fetch: (async () => {
        fetchCalls += 1;
        return new Response();
      }) as typeof fetch,
    });
    assert.equal(badMint.ok, false);
    if (!badMint.ok) assert.match(badMint.error, /XAI_API_KEY/);

    const badStt = await transcribeWithXai({
      apiKey: "key\nX-Injected: 1",
      bytes: new Uint8Array([1, 2]).buffer,
      fetch: (async () => {
        fetchCalls += 1;
        return new Response();
      }) as typeof fetch,
    });
    assert.equal(badStt.ok, false);
    assert.equal(fetchCalls, 0);

    assert.deepEqual(browserWsProtocols("bad token"), []);
    assert.deepEqual(browserWsProtocols("tok,extra"), []);
    assert.deepEqual(browserWsProtocols("tok\r\nbad"), []);

    const clampedMint = await mintRealtimeClientSecret({
      apiKey: "test-key-not-for-production",
      timeoutMs: 1e15,
      fetch: (async (_url, init) => {
        assert.equal(init?.signal?.aborted, false);
        return new Response(JSON.stringify({ value: "tok,comma" }), { status: 200 });
      }) as typeof fetch,
    });
    assert.equal(clampedMint.ok, false);

    const clampedStt = await transcribeWithXai({
      apiKey: "test-key-not-for-production",
      bytes: new Uint8Array([1, 2]).buffer,
      timeoutMs: 1e15,
      fetch: (async (_url, init) => {
        assert.equal(init?.signal?.aborted, false);
        return new Response(JSON.stringify({ text: "ok" }), { status: 200 });
      }) as typeof fetch,
    });
    assert.equal(clampedStt.ok, true);
  });

  it("cancels response.body on non-OK responses and falls back to 300s when expiresSeconds <= 0", async () => {
    let mintCancelled = false;
    let seenSeconds: number | undefined;
    const mintRes = await mintRealtimeClientSecret({
      apiKey: "test-key-not-for-production",
      expiresSeconds: 0,
      fetch: (async (_url, init) => {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as { expires_after?: { seconds?: number } };
        seenSeconds = parsed.expires_after?.seconds;
        return {
          ok: false,
          status: 502,
          body: {
            cancel: async () => {
              mintCancelled = true;
            },
          },
        } as unknown as Response;
      }) as typeof fetch,
    });
    assert.equal(seenSeconds, 300);
    assert.equal(mintRes.ok, false);
    assert.equal(mintCancelled, true);

    let sttCancelled = false;
    const sttRes = await transcribeWithXai({
      apiKey: "test-key-not-for-production",
      bytes: new Uint8Array([1, 2, 3, 4]).buffer,
      fetch: (async () =>
        ({
          ok: false,
          status: 503,
          body: {
            cancel: async () => {
              sttCancelled = true;
            },
          },
        }) as unknown as Response) as typeof fetch,
    });
    assert.equal(sttRes.ok, false);
    assert.equal(sttCancelled, true);
  });
});
