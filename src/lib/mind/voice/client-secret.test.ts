import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatClientSecretHttpError, mintRealtimeClientSecret } from "./client-secret.ts";
import { MAX_CLIENT_SECRET_API_KEY_CHARS, MAX_CLIENT_SECRET_CHARS } from "./client-secret.ts";

describe("mintRealtimeClientSecret", () => {
  it("refuses when no voice key is configured", async () => {
    const result = await mintRealtimeClientSecret({ env: {}, secretsPath: "/tmp/amcos-missing-voice-secrets.env" });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /No speech key/);
  });

  it("returns the ephemeral value from a mocked xAI response without exposing the management key", async () => {
    const result = await mintRealtimeClientSecret({
      env: { XAI_VOICE_API_KEY: "xai-test-voice-key-not-real" },
      fetchImpl: async (_url, init) => {
        const auth = String((init?.headers as Record<string, string>)?.Authorization || "");
        assert.match(auth, /^Bearer xai-test-voice-key-not-real$/);
        const body = JSON.parse(String(init?.body || "{}")) as { expires_after?: { seconds?: number }; session?: unknown };
        assert.equal(body.session, undefined);
        assert.equal(body.expires_after?.seconds, 300);
        return new Response(JSON.stringify({ value: "xai-realtime-client-secret-test", expires_at: 123 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.value, "xai-realtime-client-secret-test");
      assert.equal(result.expiresAt, 123);
    }
  });

  it("maps secret HTTP failures to distinct visible messages", () => {
    assert.match(formatClientSecretHttpError(401), /refused/);
    assert.match(formatClientSecretHttpError(403), /refused/);
    assert.match(formatClientSecretHttpError(429), /rate limit/);
    assert.match(formatClientSecretHttpError(503), /unavailable/);
    assert.match(formatClientSecretHttpError(Number.NaN), /unexpected status/);
    assert.match(formatClientSecretHttpError(Number.POSITIVE_INFINITY), /unexpected status/);
  });

  it("surfaces timeout when the secret service hangs", async () => {
    const result = await mintRealtimeClientSecret({
      env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" },
      fetchImpl: async () => {
        throw new Error("The operation was aborted due to timeout");
      },
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /did not answer in time/);
  });

  it("maps non-OK HTTP from a mock fetch", async () => {
    const result = await mintRealtimeClientSecret({
      env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" },
      fetchImpl: async () => new Response("nope", { status: 401 }),
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /refused \(401\)/);
  });

  it("rejects null, array, non-string token, and whitespace-only token JSON payloads without throwing", async () => {
    for (const raw of ["null", "[]", JSON.stringify({ value: 42 }), JSON.stringify({ value: "   " })]) {
      const result = await mintRealtimeClientSecret({
        env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" },
        fetchImpl: async () => new Response(raw, { status: 200, headers: { "content-type": "application/json" } }),
      });
      assert.equal(result.ok, false);
    }
  });

  it("normalizes non-finite expiresSeconds/timeoutMs and non-finite expires_at safely", async () => {
    let seenSeconds: unknown;
    const result = await mintRealtimeClientSecret({
      env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" },
      expiresSeconds: Number.NaN,
      timeoutMs: -5,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body || "{}")) as { expires_after?: { seconds?: unknown } };
        seenSeconds = body.expires_after?.seconds;
        return new Response(JSON.stringify({ value: "  tok-123  ", expires_at: "not-a-number" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    assert.equal(seenSeconds, 300);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.value, "tok-123");
      assert.equal(result.expiresAt, 0);
    }
  });
  it("clamps oversized/sub-ms timeoutMs and rejects ephemeral tokens with whitespace, commas, or control chars", async () => {
    for (const timeoutMs of [0.5, 1e15]) {
      const ok = await mintRealtimeClientSecret({
        env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" },
        timeoutMs,
        fetchImpl: async (_url, init) => {
          assert.equal(init?.signal?.aborted, false);
          return new Response(JSON.stringify({ value: "tok-ok", expires_at: 999 }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      });
      assert.equal(ok.ok, true);
    }

    for (const badToken of ["tok with space", "tok,comma", "tok\r\ninjected", "\u0000\u202e"]) {
      const bad = await mintRealtimeClientSecret({
        env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" },
        fetchImpl: async () =>
          new Response(JSON.stringify({ value: badToken, expires_at: 999 }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      });
      assert.equal(bad.ok, false);
    }
  });

  it("cancels response.body on non-OK HTTP responses to avoid leaking sockets", async () => {
    let cancelled = false;
    const res = await mintRealtimeClientSecret({
      env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" },
      fetchImpl: async () =>
        ({
          ok: false,
          status: 503,
          body: {
            cancel: async () => {
              cancelled = true;
            },
          },
        }) as unknown as Response,
    });
    assert.equal(res.ok, false);
    assert.equal(cancelled, true);
  });

  it("rejects non-ASCII/space apiKeys, non-ASCII ephemeral tokens, non-function fetchImpl, and nullish/sync-throwing cancel responses", async () => {
    let called = false;
    for (const badKey of ["xai-key-\u2014-unicode", "xai key with space"]) {
      const res = await mintRealtimeClientSecret({
        env: { XAI_VOICE_API_KEY: badKey },
        fetchImpl: async () => {
          called = true;
          return new Response();
        },
      });
      assert.equal(res.ok, false);
      assert.equal(called, false);
    }

    const nonAsciiToken = await mintRealtimeClientSecret({
      env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" },
      fetchImpl: async () =>
        new Response(JSON.stringify({ value: "tok-\u00e9-nonascii", expires_at: 999 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    assert.equal(nonAsciiToken.ok, false);

    const badFetch = await mintRealtimeClientSecret({
      env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" },
      fetchImpl: "not-a-fn" as unknown as typeof fetch,
    });
    assert.equal(badFetch.ok, false);

    const nullResp = await mintRealtimeClientSecret({
      env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" },
      fetchImpl: (async () => null) as unknown as typeof fetch,
    });
    assert.equal(nullResp.ok, false);

    const syncThrowCancel = await mintRealtimeClientSecret({
      env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" },
      fetchImpl: (async () => ({
        ok: false,
        status: 503,
        body: {
          cancel() {
            throw new Error("sync cancel boom");
          },
        },
      })) as unknown as typeof fetch,
    });
    assert.equal(syncThrowCancel.ok, false);
    if (!syncThrowCancel.ok) assert.match(syncThrowCancel.error, /503/);
  });

  it("single-reads hostile/flipping response and payload getters and returns frozen results (cycle 704)", async () => {
    let bodyReads = 0;
    const cancelThisValues: unknown[] = [];
    const bodyObj = {
      cancel(this: unknown) {
        cancelThisValues.push(this);
      },
    };
    const throwingOkResp = await mintRealtimeClientSecret({
      env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" },
      fetchImpl: (async () => ({
        get ok() {
          throw new Error("hostile ok getter");
        },
        get body() {
          bodyReads += 1;
          return bodyReads === 1 ? bodyObj : { cancel() { throw new Error("should not be read twice"); } };
        },
      })) as unknown as typeof fetch,
    });
    assert.equal(throwingOkResp.ok, false);
    assert.equal(Object.isFrozen(throwingOkResp), true);
    assert.equal(bodyReads, 1);
    assert.equal(cancelThisValues[0], bodyObj);

    let valueReads = 0;
    let expiresReads = 0;
    const flippingPayload = {
      get value() {
        valueReads += 1;
        return valueReads === 1 ? "ephemeral-secret-ok" : "flipped-bad";
      },
      get expires_at() {
        expiresReads += 1;
        return expiresReads === 1 ? 1_900_000_000 : Number.NaN;
      },
    };
    const okRes = await mintRealtimeClientSecret({
      env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" },
      fetchImpl: (async () => ({
        ok: true,
        status: 200,
        async json() {
          return flippingPayload;
        },
      })) as unknown as typeof fetch,
    });
    assert.equal(okRes.ok, true);
    assert.equal(Object.isFrozen(okRes), true);
    assert.equal(valueReads, 1);
    assert.equal(expiresReads, 1);
    if (okRes.ok) {
      assert.equal(okRes.value, "ephemeral-secret-ok");
      assert.equal(okRes.expiresAt, 1_900_000_000);
    }
  });

  it("rejects oversized apiKey/token values and non-boolean response.ok (cycle 756)", async () => {
    const hugeKey = await mintRealtimeClientSecret({
      env: { XAI_VOICE_API_KEY: "k".repeat(MAX_CLIENT_SECRET_API_KEY_CHARS + 1) },
      fetchImpl: (async () => {
        throw new Error("should not fetch with oversized apiKey");
      }) as unknown as typeof fetch,
    });
    assert.equal(hugeKey.ok, false);
    assert.equal(Object.isFrozen(hugeKey), true);

    const nonBoolOk = await mintRealtimeClientSecret({
      env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" },
      fetchImpl: (async () => ({
        ok: "true",
        status: 200,
        async json() {
          return { value: "ephemeral-secret-ok", expires_at: 1_900_000_000 };
        },
      })) as unknown as typeof fetch,
    });
    assert.equal(nonBoolOk.ok, false);
    assert.equal(Object.isFrozen(nonBoolOk), true);

    const hugeToken = await mintRealtimeClientSecret({
      env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" },
      fetchImpl: (async () => ({
        ok: true,
        status: 200,
        async json() {
          return { value: "t".repeat(MAX_CLIENT_SECRET_CHARS + 1), expires_at: 1_900_000_000 };
        },
      })) as unknown as typeof fetch,
    });
    assert.equal(hugeToken.ok, false);
    assert.equal(Object.isFrozen(hugeToken), true);
  });

  it("rejects array input/env/response and guards hostile globalThis.fetch getter (cycle 766)", async () => {
    const arrInput = Object.assign([], {
      env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" },
      fetchImpl: async () => {
        throw new Error("should not use fetchImpl from array input");
      },
    });
    // Array input is ignored (treated as {}), and array response is rejected cleanly
    const arrResp = await mintRealtimeClientSecret({
      env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" },
      fetchImpl: (async () =>
        Object.assign([], {
          ok: true,
          status: 200,
          async json() {
            return { value: "ephemeral-secret-ok", expires_at: 1_900_000_000 };
          },
        })) as unknown as typeof fetch,
    });
    assert.equal(arrResp.ok, false);
    assert.equal(Object.isFrozen(arrResp), true);

    // Hostile globalThis.fetch getter must not throw when fetchImpl is omitted
    const prevFetchDesc = Object.getOwnPropertyDescriptor(globalThis, "fetch");
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      get() {
        throw new Error("hostile global fetch getter");
      },
    });
    try {
      const noFetchRes = await mintRealtimeClientSecret({
        env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" },
      });
      assert.equal(noFetchRes.ok, false);
      assert.match(noFetchRes.error, /unavailable/i);

      // Array input must not crash even with hostile global fetch
      const arrInputRes = await mintRealtimeClientSecret(arrInput as unknown as Parameters<typeof mintRealtimeClientSecret>[0]);
      assert.equal(arrInputRes.ok, false);
      assert.equal(Object.isFrozen(arrInputRes), true);
    } finally {
      if (prevFetchDesc) Object.defineProperty(globalThis, "fetch", prevFetchDesc);
      else delete (globalThis as unknown as { fetch?: unknown }).fetch;
    }
  });
});
