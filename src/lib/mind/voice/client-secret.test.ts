import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatClientSecretHttpError, mintRealtimeClientSecret } from "./client-secret.ts";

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

  it("cancels an oversized ephemeral-secret response before parsing token data", async () => {
    let reads = 0;
    let canceled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        reads++;
        controller.enqueue(new Uint8Array(reads === 1 ? 64_000 : 1));
        if (reads === 2) controller.enqueue(new Uint8Array(10_000));
      },
      cancel() { canceled = true; },
    });
    const result = await mintRealtimeClientSecret({
      env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" },
      fetchImpl: async () => new Response(stream, { status: 200 }),
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /oversized response/i);
    assert.equal(reads, 2);
    assert.equal(canceled, true);
  });

  it("maps secret HTTP failures to distinct visible messages", () => {
    assert.match(formatClientSecretHttpError(401), /refused/);
    assert.match(formatClientSecretHttpError(403), /refused/);
    assert.match(formatClientSecretHttpError(429), /rate limit/);
    assert.match(formatClientSecretHttpError(503), /unavailable/);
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

  it("pauses realtime session minting after repeated upstream failures", async () => {
    const { CircuitRegistry } = await import("../integration-resilience.ts");
    let clock = 1_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    const key = "owner:owner-c:voice:session";
    let calls = 0;
    let fail = true;
    const fetchImpl = (async () => {
      calls += 1;
      if (fail) return new Response("", { status: 503 });
      return new Response(JSON.stringify({ value: "ephemeral-token", expires_at: 9_999_999 }), { status: 200 });
    }) as unknown as typeof fetch;
    const input = { env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" }, fetchImpl, circuits, circuitKey: key };
    for (let attempt = 0; attempt < 2; attempt++) {
      const failed = await mintRealtimeClientSecret(input);
      assert.equal(failed.ok, false);
    }
    assert.equal(circuits.snapshot(key)?.state, "open");
    const before = calls;
    const paused = await mintRealtimeClientSecret(input);
    assert.equal(paused.ok, false);
    if (!paused.ok) assert.match(paused.error, /paused after repeated upstream failures/);
    assert.equal(calls, before, "an open circuit makes no request");
    clock += 6_000;
    fail = false;
    const recovered = await mintRealtimeClientSecret(input);
    assert.equal(recovered.ok, true);
    assert.equal(circuits.snapshot(key)?.state, "closed");
  });
});

describe("client-secret half-open trial resolution", () => {
  it("closes on an unusable 2xx body and on a client refusal", async () => {
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  let clock = 60_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-cs:voice:session";
  const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  const input = (fetchImpl: typeof fetch) => ({ env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" }, fetchImpl, circuits, circuitKey: key });
  await mintRealtimeClientSecret(input(reply(503, {})));
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  const noToken = await mintRealtimeClientSecret(input(reply(200, {})));
  assert.equal(noToken.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed");
  await mintRealtimeClientSecret(input(reply(503, {})));
  clock += 5_000;
  await mintRealtimeClientSecret(input(reply(400, {})));
  assert.equal(circuits.snapshot(key)?.state, "closed");
  });
});

describe("client-secret body-read timeout", () => {
  it("records an outage when the 2xx body read is aborted by the request deadline", async () => {
    const { CircuitRegistry } = await import("../integration-resilience.ts");
    let clock = 61_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:owner-cs-timeout:voice:session";
    const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    const timedOut = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      json: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
    })) as unknown as typeof fetch;
    const input = (fetchImpl: typeof fetch) => ({ env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" }, fetchImpl, circuits, circuitKey: key });
    await mintRealtimeClientSecret(input(reply(503, {})));
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    const timedOutResult = await mintRealtimeClientSecret(input(timedOut));
    assert.equal(timedOutResult.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "open", "a body-read timeout must stay an outage");
  });
});

it("a normalized client-secret body abort with TimeoutError reason reopens the trial", async () => {
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  let clock = 62_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-cs-normalized:voice:session";
  const input = (fetchImpl: typeof fetch, signal?: AbortSignal) => ({
    env: { XAI_VOICE_API_KEY: "xai-test-key-not-real" }, fetchImpl, circuits, circuitKey: key, signal,
  });
  await mintRealtimeClientSecret(input((async () => new Response("{}", { status: 503 })) as typeof fetch));
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  const controller = new AbortController();
  const normalizedAbort = (async () => ({
    ok: true, status: 200, headers: new Headers(),
    json: async () => {
      controller.abort(new DOMException("The operation timed out", "TimeoutError"));
      throw new TypeError("The operation was aborted");
    },
  })) as unknown as typeof fetch;
  const result = await mintRealtimeClientSecret(input(normalizedAbort, controller.signal));
  assert.equal(result.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "open", "normalized timeout must reopen the half-open client-secret circuit");
});
