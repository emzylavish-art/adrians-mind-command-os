import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { browserWsProtocols, MAX_REALTIME_API_KEY_CHARS, MAX_REALTIME_MODEL_CHARS, MAX_REALTIME_SECRET_CHARS, mintRealtimeClientSecret, realtimeWsUrl, transcribeWithXai } from "./realtime.ts";
import { MAX_VOICE_TRANSCRIPT_CHARS } from "./limits.ts";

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

  it("guards nullish input, non-ASCII keys/tokens, oversized STT buffers, non-function fetch, nullish responses, and throwing body.cancel", async () => {
    const nullMint = await mintRealtimeClientSecret(null as unknown as Parameters<typeof mintRealtimeClientSecret>[0]);
    assert.equal(nullMint.ok, false);

    const nullStt = await transcribeWithXai(null as unknown as Parameters<typeof transcribeWithXai>[0]);
    assert.equal(nullStt.ok, false);

    let fetchCalls = 0;
    const countingFetch = (async () => {
      fetchCalls += 1;
      return new Response("{}", { status: 200 });
    }) as typeof fetch;

    for (const badKey of ["sk-bad key", "sk-em—dash", "sk-bad\nkey"]) {
      const m = await mintRealtimeClientSecret({ apiKey: badKey, fetch: countingFetch });
      assert.equal(m.ok, false);
      const s = await transcribeWithXai({ apiKey: badKey, fetch: countingFetch, bytes: new Uint8Array([1]).buffer });
      assert.equal(s.ok, false);
    }
    assert.equal(fetchCalls, 0);

    assert.deepEqual(browserWsProtocols("tok—bad"), []);
    const nonAsciiToken = await mintRealtimeClientSecret({
      apiKey: "test-key",
      fetch: (async () => new Response(JSON.stringify({ value: "tok—bad", expires_at: 9999999999 }), { status: 200 })) as typeof fetch,
    });
    assert.equal(nonAsciiToken.ok, false);

    const oversized = await transcribeWithXai({
      apiKey: "test-key",
      fetch: countingFetch,
      bytes: new ArrayBuffer(25 * 1024 * 1024 + 1),
    });
    assert.equal(oversized.ok, false);
    assert.equal(fetchCalls, 0);

    const badFetchMint = await mintRealtimeClientSecret({ apiKey: "test-key", fetch: null as unknown as typeof fetch });
    assert.equal(badFetchMint.ok, false);

    const badFetchStt = await transcribeWithXai({
      apiKey: "test-key",
      fetch: null as unknown as typeof fetch,
      bytes: new Uint8Array([1, 2]).buffer,
    });
    assert.equal(badFetchStt.ok, false);

    const nullRespMint = await mintRealtimeClientSecret({
      apiKey: "test-key",
      fetch: (async () => null as unknown as Response) as typeof fetch,
    });
    assert.equal(nullRespMint.ok, false);

    const throwingCancelStt = await transcribeWithXai({
      apiKey: "test-key",
      bytes: new Uint8Array([1, 2]).buffer,
      fetch: (async () =>
        ({
          ok: false,
          status: 500,
          body: {
            cancel: () => {
              throw new Error("sync cancel boom");
            },
          },
        }) as unknown as Response) as typeof fetch,
    });
    assert.equal(throwingCancelStt.ok, false);
    if (!throwingCancelStt.ok) assert.match(throwingCancelStt.error, /500/);
  });

  it("single-reads hostile/flipping input, response, and payload getters and returns frozen results (cycle 704)", async () => {
    let valueReads = 0;
    let expiresReads = 0;
    const mintRes = await mintRealtimeClientSecret({
      apiKey: "test-key",
      fetch: (async () =>
        ({
          ok: true,
          status: 200,
          async json() {
            return {
              get value() {
                valueReads += 1;
                return valueReads === 1 ? "tok-704" : "";
              },
              get expires_at() {
                expiresReads += 1;
                return expiresReads === 1 ? 123456 : -1;
              },
            };
          },
        }) as unknown as Response) as typeof fetch,
    });
    assert.equal(mintRes.ok, true);
    assert.equal(Object.isFrozen(mintRes), true);
    assert.equal(valueReads, 1);
    assert.equal(expiresReads, 1);
    if (mintRes.ok) {
      assert.equal(mintRes.value, "tok-704");
      assert.equal(mintRes.expiresAt, 123456);
    }

    let bytesReads = 0;
    let textReads = 0;
    const buf = new Uint8Array([1, 2, 3, 4]).buffer;
    const sttRes = await transcribeWithXai({
      apiKey: "test-key",
      get bytes() {
        bytesReads += 1;
        return bytesReads === 1 ? buf : new ArrayBuffer(0);
      },
      fetch: (async () =>
        ({
          ok: true,
          status: 200,
          async json() {
            return {
              get text() {
                textReads += 1;
                return textReads === 1 ? "hello world" : "";
              },
            };
          },
        }) as unknown as Response) as typeof fetch,
    });
    assert.equal(sttRes.ok, true);
    assert.equal(Object.isFrozen(sttRes), true);
    assert.equal(bytesReads, 1);
    assert.equal(textReads, 1);
    if (sttRes.ok) assert.equal(sttRes.text, "hello world");
  });

  it("bounds apiKey, model, secret, and STT transcript sizes and requires boolean response.ok (cycle 757)", async () => {
    // Oversized model falls back to default
    const hugeModel = "m".repeat(MAX_REALTIME_MODEL_CHARS + 1);
    assert.equal(realtimeWsUrl(hugeModel), "wss://api.x.ai/v1/realtime?model=grok-voice-latest");

    // Oversized ephemeral value rejected
    assert.deepEqual(browserWsProtocols("s".repeat(MAX_REALTIME_SECRET_CHARS + 1)), []);

    // Oversized API key rejected before fetch
    let called = 0;
    const countingFetch = (async () => {
      called += 1;
      return { ok: true, status: 200, async json() { return { value: "ok", text: "ok" }; } } as unknown as Response;
    }) as typeof fetch;

    const oversizedKeyMint = await mintRealtimeClientSecret({
      apiKey: "k".repeat(MAX_REALTIME_API_KEY_CHARS + 1),
      fetch: countingFetch,
    });
    assert.equal(oversizedKeyMint.ok, false);
    const oversizedKeyStt = await transcribeWithXai({
      apiKey: "k".repeat(MAX_REALTIME_API_KEY_CHARS + 1),
      bytes: new Uint8Array([1, 2]).buffer,
      fetch: countingFetch,
    });
    assert.equal(oversizedKeyStt.ok, false);
    assert.equal(called, 0);

    // Non-boolean truthy response.ok rejected for both mint and STT
    const truthyOkMint = await mintRealtimeClientSecret({
      apiKey: "test-key",
      fetch: (async () =>
        ({
          ok: "yes",
          status: 200,
          async json() { return { value: "tok-1" }; },
        }) as unknown as Response) as typeof fetch,
    });
    assert.equal(truthyOkMint.ok, false);

    const truthyOkStt = await transcribeWithXai({
      apiKey: "test-key",
      bytes: new Uint8Array([1, 2]).buffer,
      fetch: (async () =>
        ({
          ok: 1,
          status: 200,
          async json() { return { text: "hello" }; },
        }) as unknown as Response) as typeof fetch,
    });
    assert.equal(truthyOkStt.ok, false);

    // Oversized secret token in mint payload rejected
    const hugeSecretMint = await mintRealtimeClientSecret({
      apiKey: "test-key",
      fetch: (async () =>
        ({
          ok: true,
          status: 200,
          async json() { return { value: "x".repeat(MAX_REALTIME_SECRET_CHARS + 1) }; },
        }) as unknown as Response) as typeof fetch,
    });
    assert.equal(hugeSecretMint.ok, false);

    // Oversized STT transcript clamped to MAX_VOICE_TRANSCRIPT_CHARS without splitting surrogate pairs
    const emojiTail = "a".repeat(MAX_VOICE_TRANSCRIPT_CHARS - 1) + "\u{1F600}" + "b".repeat(500);
    const clampedStt = await transcribeWithXai({
      apiKey: "test-key",
      bytes: new Uint8Array([1, 2]).buffer,
      fetch: (async () =>
        ({
          ok: true,
          status: 200,
          async json() { return { text: emojiTail }; },
        }) as unknown as Response) as typeof fetch,
    });
    assert.equal(clampedStt.ok, true);
    if (clampedStt.ok) {
      assert.equal(clampedStt.text.length, MAX_VOICE_TRANSCRIPT_CHARS - 1);
      assert.equal(clampedStt.text, "a".repeat(MAX_VOICE_TRANSCRIPT_CHARS - 1));
    }
  });
});
