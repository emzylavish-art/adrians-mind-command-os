import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  applyXaiInferenceSecrets,
  callXaiChat,
  readXaiApiKey,
  readXaiInferenceSecretsFile,
  resolveXaiInferenceApiKey,
} from "./xai-adapter.ts";

/** Well-formed fake inference key (shape only; never a real secret). */
const FAKE_INFERENCE = "xai-testinvalidkey00000000000001";

describe("xai adapter", () => {
  it("returns unavailable missing_key with no fabricated reply when XAI_API_KEY is unset", async () => {
    const keyed = readXaiApiKey({});
    assert.equal(keyed.ok, false);
    if (keyed.ok) return;
    assert.equal(keyed.state, "unavailable");
    assert.equal(keyed.reason, "missing_key");
    assert.equal(keyed.text, "");
    assert.match(keyed.error, /unavailable|missing/i);

    let called = false;
    const result = await callXaiChat({
      prompt: "Reply with exactly: VERIFY-OK",
      env: {},
      skipSecretsFile: true,
      fetchImpl: async () => {
        called = true;
        return new Response(JSON.stringify({ choices: [{ message: { content: "fabricated" } }] }), { status: 200 });
      },
    });
    assert.equal(called, false);
    assert.equal(result.ok, false);
    assert.equal(result.state, "unavailable");
    if (!result.ok) assert.equal(result.reason, "missing_key");
    assert.equal(result.text, "");
  });

  it("reports invalid_key without inventing text when xAI rejects the key", async () => {
    const result = await callXaiChat({
      prompt: "Reply with exactly: VERIFY-OK",
      env: { XAI_API_KEY: FAKE_INFERENCE },
      skipSecretsFile: true,
      fetchImpl: async () =>
        new Response(JSON.stringify({ code: "invalid-argument", error: "Incorrect API key provided." }), {
          status: 400,
          headers: { "x-request-id": "req-test" },
        }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.state, "unavailable");
    if (!result.ok) assert.equal(result.reason, "invalid_key");
    assert.equal(result.text, "");
    assert.equal(result.status, 400);
    assert.doesNotMatch(result.error, /xai-testinvalidkey/);
  });

  it("refuses process env that holds the management key when no secrets file is present", () => {
    const env: Record<string, string | undefined> = {
      XAI_API_KEY: "xai-management-same-key-000001",
      XAI_MANAGEMENT_KEY: "xai-management-same-key-000001",
    };
    const missingPath = join(tmpdir(), `xai-absent-${Date.now()}.env`);
    const resolved = resolveXaiInferenceApiKey(env, missingPath);
    assert.equal(resolved.ok, false);
    if (resolved.ok) return;
    assert.equal(resolved.state, "unavailable");
    assert.equal(resolved.reason, "misconfigured_management_key");
    assert.match(resolved.error, /misconfigured: management key/i);
    assert.equal(resolved.text, "");
  });

  it("prefers the inference secrets file over a process env that holds the management key", () => {
    const dir = mkdtempSync(join(tmpdir(), "xai-sec-"));
    const path = join(dir, "xai_inference.env");
    try {
      writeFileSync(path, `export XAI_API_KEY=${FAKE_INFERENCE}\n`);
      const env: Record<string, string | undefined> = {
        XAI_API_KEY: "xai-management-same-key-000001",
        XAI_MANAGEMENT_KEY: "xai-management-same-key-000001",
      };
      const resolved = resolveXaiInferenceApiKey(env, path);
      assert.equal(resolved.ok, true);
      if (!resolved.ok) return;
      assert.equal(resolved.key, FAKE_INFERENCE);
      assert.equal(env.XAI_API_KEY, FAKE_INFERENCE);
      assert.notEqual(resolved.key, env.XAI_MANAGEMENT_KEY);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("xai secrets file", () => {
  it("loads export XAI_API_KEY from a secrets file into env", () => {
    const dir = mkdtempSync(join(tmpdir(), "xai-sec-"));
    const path = join(dir, "xai_inference.env");
    try {
      writeFileSync(path, `export XAI_API_KEY=${FAKE_INFERENCE}\n`);
      const env: Record<string, string | undefined> = {};
      assert.equal(applyXaiInferenceSecrets(env, path), true);
      assert.equal(env.XAI_API_KEY, FAKE_INFERENCE);
      assert.equal(readXaiInferenceSecretsFile(path), FAKE_INFERENCE);
      assert.equal(readXaiApiKey(env).ok, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not invent a key when the secrets file is absent", () => {
    const env: Record<string, string | undefined> = {};
    assert.equal(applyXaiInferenceSecrets(env, join(tmpdir(), "missing-xai-inference.env")), false);
    assert.equal(readXaiApiKey(env).ok, false);
  });
});

describe("xai 429 backoff helper", () => {
  it("honours a usable Retry-After and otherwise jitters with non-overlapping attempt ranges", async () => {
    const { xaiRateLimitBackoffMs, XAI_RATE_LIMIT_DEFAULT_BACKOFF_MS, XAI_RATE_LIMIT_MAX_BACKOFF_MS } = await import("./xai-adapter.ts");
    assert.equal(xaiRateLimitBackoffMs("1", 1), 1_000);
    assert.equal(xaiRateLimitBackoffMs("999999", 1), XAI_RATE_LIMIT_MAX_BACKOFF_MS);
    // unusable header falls back to jittered exponential from the existing default
    const low = xaiRateLimitBackoffMs("garbage", 1, { rng: () => 0 });
    const high = xaiRateLimitBackoffMs("garbage", 1, { rng: () => 0.999999 });
    assert.ok(low >= Math.round(XAI_RATE_LIMIT_DEFAULT_BACKOFF_MS * 0.8) - 1);
    assert.ok(high <= XAI_RATE_LIMIT_MAX_BACKOFF_MS);
    assert.equal(xaiRateLimitBackoffMs(null, 1, { rng: () => 0.5 }), XAI_RATE_LIMIT_DEFAULT_BACKOFF_MS);
    // later attempts never schedule sooner than an earlier attempt's slowest case
    const attempt1Max = xaiRateLimitBackoffMs(null, 1, { rng: () => 0.999999 });
    const attempt2Min = xaiRateLimitBackoffMs(null, 2, { rng: () => 0 });
    assert.ok(attempt2Min >= attempt1Max);
    assert.ok(xaiRateLimitBackoffMs(null, 9, { rng: () => 0.999999 }) <= XAI_RATE_LIMIT_MAX_BACKOFF_MS);
  });
});

describe("xai adapter circuit breaker", () => {
  it("pauses callXaiChat and listXaiModels while the owner grok breaker is open, then recovers after cooldown", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const { listXaiModels } = await import("./xai-adapter.ts");
    let clock = 10_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    const env = { XAI_API_KEY: FAKE_INFERENCE };
    let calls = 0;
    const failing = (async () => { calls += 1; return new Response(JSON.stringify({ error: "down" }), { status: 503 }); }) as typeof fetch;
    for (let i = 0; i < 2; i += 1) {
      const failed = await callXaiChat({ prompt: "hi", env, skipSecretsFile: true, fetchImpl: failing, circuits, circuitKey: "owner:fleet-owner:grok" });
      assert.equal(failed.ok, false);
    }
    assert.equal(circuits.snapshot("owner:fleet-owner:grok")?.state, "open");
    const before = calls;
    const paused = await callXaiChat({ prompt: "hi", env, skipSecretsFile: true, fetchImpl: failing, circuits, circuitKey: "owner:fleet-owner:grok" });
    assert.equal(paused.ok, false);
    if (!paused.ok) assert.match(paused.error, /paused after repeated upstream failures/);
    assert.equal(calls, before, "no xAI request while the chat breaker is open");
    const pausedModels = await listXaiModels({ env, skipSecretsFile: true, fetchImpl: failing, circuits, circuitKey: "owner:fleet-owner:grok" });
    assert.equal(pausedModels.ok, false);
    if (!pausedModels.ok) assert.match(pausedModels.error, /paused after repeated upstream failures/);
    assert.equal(calls, before, "no xAI request while the models breaker is open");
    clock += 6_000;
    const healthy = await callXaiChat({
      prompt: "hi", env, skipSecretsFile: true, circuits, circuitKey: "owner:fleet-owner:grok",
      fetchImpl: (async () => new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 })) as typeof fetch,
    });
    assert.equal(healthy.ok, true);
    assert.equal(circuits.snapshot("owner:fleet-owner:grok")?.state, "closed");
  });
});

describe("xai adapter forwards Retry-After to the breaker", () => {
  it("resolves a half-open chat trial on an empty 2xx reply and a 403 refusal", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let clock = 12_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const env = { XAI_API_KEY: FAKE_INFERENCE };
    const key = "owner:fleet-trial:grok";
    const failing = (async () => new Response(JSON.stringify({ error: "down" }), { status: 503 })) as typeof fetch;
    await callXaiChat({ prompt: "hi", env, skipSecretsFile: true, fetchImpl: failing, circuits, circuitKey: key });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    const empty = (async () => new Response(JSON.stringify({ choices: [] }), { status: 200 })) as typeof fetch;
    const emptyReply = await callXaiChat({ prompt: "hi", env, skipSecretsFile: true, fetchImpl: empty, circuits, circuitKey: key });
    assert.equal(emptyReply.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "closed", "an empty 2xx reply is an answer, not an outage");
    await callXaiChat({ prompt: "hi", env, skipSecretsFile: true, fetchImpl: failing, circuits, circuitKey: key });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    const refused = (async () => new Response(JSON.stringify({ error: "forbidden" }), { status: 403 })) as typeof fetch;
    const refusedReply = await callXaiChat({ prompt: "hi", env, skipSecretsFile: true, fetchImpl: refused, circuits, circuitKey: key });
    assert.equal(refusedReply.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "closed", "a 403 refusal is an answer, not an outage");
  });

  it("resolves a half-open models trial on an unreadable 2xx model list", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const { listXaiModels } = await import("./xai-adapter.ts");
    let clock = 13_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const env = { XAI_API_KEY: FAKE_INFERENCE, XAI_MANAGEMENT_KEY: "xai-management-fixture" };
    const key = "owner:fleet-models:grok";
    const failing = (async () => new Response(JSON.stringify({ error: "down" }), { status: 503 })) as typeof fetch;
    await listXaiModels({ env, skipSecretsFile: true, fetchImpl: failing, circuits, circuitKey: key });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    const unreadable = (async () => new Response("not json", { status: 200 })) as typeof fetch;
    const reply = await listXaiModels({ env, skipSecretsFile: true, fetchImpl: unreadable, circuits, circuitKey: key });
    assert.equal(reply.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "closed", "an unreadable 2xx model list is not an outage");
  });

  it("extends the open cooldown to the server Retry-After on a 429", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const clock = 20_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 600_000 });
    const env = { XAI_API_KEY: FAKE_INFERENCE };
    const limited = (async () => new Response(JSON.stringify({ error: "rate limited" }), { status: 429, headers: { "retry-after": "120" } })) as typeof fetch;
    const result = await callXaiChat({ prompt: "hi", env, skipSecretsFile: true, fetchImpl: limited, circuits, circuitKey: "xai:chat", maxRetries: 0 });
    assert.equal(result.ok, false);
    const snapshot = circuits.snapshot("xai:chat");
    assert.equal(snapshot?.state, "open");
    assert.equal(snapshot?.openUntil, new Date(clock + 120_000).toISOString());
  });
});

describe("xAI adapter half-open trials resolve on client refusals", () => {
  it("closes the chat breaker when a trial receives a client refusal", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 30_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const env = { XAI_API_KEY: FAKE_INFERENCE };
  const stub = (status: number) => (async () => new Response(JSON.stringify({ error: "nope" }), { status, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
  const run = (status: number) => callXaiChat({ prompt: "hi", env, skipSecretsFile: true, fetchImpl: stub(status), circuits, maxRetries: 0 });
  const opened = await run(503);
  assert.equal(opened.ok, false);
  assert.equal(circuits.snapshot("xai:chat")?.state, "open");
  clock += 5_000;
  const refused = await run(400);
  assert.equal(refused.ok, false);
  assert.equal(circuits.snapshot("xai:chat")?.state, "closed", "a 400 refusal is a live xAI answer, not an outage");
  });
});

describe("xAI adapter body-read timeout", () => {
  it("records an outage when the chat body read is aborted by the request deadline", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let clock = 33_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const env = { XAI_API_KEY: FAKE_INFERENCE };
    const key = "owner:bodyslow:grok";
    const failing = (async () => new Response(JSON.stringify({ error: "down" }), { status: 503 })) as typeof fetch;
    await callXaiChat({ prompt: "hi", env, skipSecretsFile: true, fetchImpl: failing, circuits, circuitKey: key, maxRetries: 0 });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    // The 2xx status line arrived but the body read threw the request deadline's TimeoutError.
    const timedOut = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      json: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
    })) as unknown as typeof fetch;
    const reply = await callXaiChat({ prompt: "hi", env, skipSecretsFile: true, fetchImpl: timedOut, circuits, circuitKey: key, maxRetries: 0 });
    assert.equal(reply.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "open", "a body-read timeout must stay an outage");
  });

  it("still closes a half-open chat trial on a malformed 2xx body", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let clock = 34_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const env = { XAI_API_KEY: FAKE_INFERENCE };
    const key = "owner:bodyshape:grok";
    const failing = (async () => new Response(JSON.stringify({ error: "down" }), { status: 503 })) as typeof fetch;
    await callXaiChat({ prompt: "hi", env, skipSecretsFile: true, fetchImpl: failing, circuits, circuitKey: key, maxRetries: 0 });
    clock += 5_000;
    const malformed = (async () => new Response("not json at all", { status: 200 })) as typeof fetch;
    const reply = await callXaiChat({ prompt: "hi", env, skipSecretsFile: true, fetchImpl: malformed, circuits, circuitKey: key, maxRetries: 0 });
    assert.equal(reply.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "closed", "a malformed 2xx body is a shape defect, not an outage");
  });
});

describe("xAI adapter model list body-read timeout", () => {
  it("records an outage when the models body read is aborted by the request deadline", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const { listXaiModels } = await import("./xai-adapter.ts");
    let clock = 35_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const env = { XAI_API_KEY: FAKE_INFERENCE, XAI_MANAGEMENT_KEY: "xai-management-fixture" };
    const key = "owner:models-timeout:grok";
    const failing = (async () => new Response(JSON.stringify({ error: "down" }), { status: 503 })) as typeof fetch;
    await listXaiModels({ env, skipSecretsFile: true, fetchImpl: failing, circuits, circuitKey: key });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    const timedOut = (async () => ({
      ok: true, status: 200, headers: new Headers({ "x-request-id": "req-timeout" }),
      json: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
    })) as unknown as typeof fetch;
    const reply = await listXaiModels({ env, skipSecretsFile: true, fetchImpl: timedOut, circuits, circuitKey: key });
    assert.equal(reply.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "open", "a body-read timeout must stay an outage");
  });
});
