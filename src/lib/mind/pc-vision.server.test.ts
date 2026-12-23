import assert from "node:assert/strict";
import { test } from "node:test";
import { ownerScreenshotReader } from "./pc-vision.server.ts";

test("ownerScreenshotReader refuses blank owner or empty image without calling fetch", async (t) => {
  const origFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    throw new Error("fetch must not be called");
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = origFetch; });

  assert.match(await ownerScreenshotReader("   ")(Buffer.from("png")), /Sign in is required/i);
  assert.match(await ownerScreenshotReader("owner-1")(Buffer.alloc(0)), /No screenshot image/i);
  assert.equal(calls, 0);
});

test("ownerScreenshotReader fails closed when XAI_API_KEY is missing", async (t) => {
  const prior = process.env.XAI_API_KEY;
  const priorAlt = process.env.XAI_INFERENCE_ENV_FILE;
  delete process.env.XAI_API_KEY;
  process.env.XAI_INFERENCE_ENV_FILE = "/nonexistent-mind-test.env";
  let calls = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    calls++;
    throw new Error("fetch must not be called");
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
    if (prior === undefined) delete process.env.XAI_API_KEY; else process.env.XAI_API_KEY = prior;
    if (priorAlt === undefined) delete process.env.XAI_INFERENCE_ENV_FILE; else process.env.XAI_INFERENCE_ENV_FILE = priorAlt;
  });

  const text = await ownerScreenshotReader("owner-1")(Buffer.from("fake-png"));
  assert.match(text, /No configured vision provider is available/i);
  assert.equal(calls, 0);
});

test("pc vision resolves a half-open trial on an empty 2xx reading and on a client refusal", async (t) => {
  const prior = process.env.XAI_API_KEY;
  process.env.XAI_API_KEY = "xai-testinvalidkey00000000000001";
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
    if (prior === undefined) delete process.env.XAI_API_KEY; else process.env.XAI_API_KEY = prior;
  });
  const { sharedIntegrationCircuits } = await import("./integration-resilience.ts");
  const owner = "pc-vision-trial-owner";
  const key = `owner:${owner}:vision:screenshot`;
  let now = Date.now() + 5 * 60_000;
  const priorOptions = (sharedIntegrationCircuits as unknown as { options: unknown }).options;
  (sharedIntegrationCircuits as unknown as { options: unknown }).options = { now: () => now, failureThreshold: 1, cooldownMs: 5_000 };
  try {
    sharedIntegrationCircuits.reset();
    globalThis.fetch = (async () => new Response("{}", { status: 503 })) as unknown as typeof fetch;
    await ownerScreenshotReader(owner)(Buffer.from("png"));
    assert.equal(sharedIntegrationCircuits.snapshot(key)?.state, "open");
    now += 5_000;
    // A 2xx with no reading still means the endpoint answered.
    globalThis.fetch = (async () => new Response(JSON.stringify({ output: [] }), { status: 200 })) as unknown as typeof fetch;
    assert.match(await ownerScreenshotReader(owner)(Buffer.from("png")), /no reading/i);
    assert.equal(sharedIntegrationCircuits.snapshot(key)?.state, "closed");
    // A client refusal also resolves the trial.
    globalThis.fetch = (async () => new Response("{}", { status: 503 })) as unknown as typeof fetch;
    await ownerScreenshotReader(owner)(Buffer.from("png"));
    now += 5_000;
    globalThis.fetch = (async () => new Response("{}", { status: 400 })) as unknown as typeof fetch;
    assert.match(await ownerScreenshotReader(owner)(Buffer.from("png")), /HTTP 400/);
    assert.equal(sharedIntegrationCircuits.snapshot(key)?.state, "closed");
  } finally {
    (sharedIntegrationCircuits as unknown as { options: unknown }).options = priorOptions;
    sharedIntegrationCircuits.success(key);
  }
});

test("pc vision releases a half-open trial when a 2xx body breaks mid-read", async (t) => {
  const prior = process.env.XAI_API_KEY;
  process.env.XAI_API_KEY = "xai-testinvalidkey00000000000001";
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
    if (prior === undefined) delete process.env.XAI_API_KEY; else process.env.XAI_API_KEY = prior;
  });
  const { sharedIntegrationCircuits } = await import("./integration-resilience.ts");
  const owner = "pc-vision-body-owner";
  const key = `owner:${owner}:vision:screenshot`;
  let now = Date.now() + 6 * 60_000;
  const priorOptions = (sharedIntegrationCircuits as unknown as { options: unknown }).options;
  (sharedIntegrationCircuits as unknown as { options: unknown }).options = { now: () => now, failureThreshold: 1, cooldownMs: 5_000 };
  try {
    sharedIntegrationCircuits.reset();
    globalThis.fetch = (async () => new Response("{}", { status: 503 })) as unknown as typeof fetch;
    await ownerScreenshotReader(owner)(Buffer.from("png"));
    assert.equal(sharedIntegrationCircuits.snapshot(key)?.state, "open");
    now = Date.parse(sharedIntegrationCircuits.snapshot(key)?.openUntil ?? "") + 1;
    globalThis.fetch = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      json: async () => { throw new SyntaxError("body stream broke"); },
    })) as unknown as typeof fetch;
    const text = await ownerScreenshotReader(owner)(Buffer.from("png"));
    assert.match(text, /unreadable response/i);
    assert.equal(sharedIntegrationCircuits.snapshot(key)?.state, "closed");
  } finally {
    (sharedIntegrationCircuits as unknown as { options: unknown }).options = priorOptions;
    sharedIntegrationCircuits.success(key);
  }
});

test("pc vision releases a half-open trial when a local resource-policy block refuses dispatch", async (t) => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const prior = process.env.XAI_API_KEY;
  process.env.XAI_API_KEY = "xai-testinvalidkey00000000000001";
  const origFetch = globalThis.fetch;
  const priorDb = process.env.DATABASE_URL;
  const priorVercel = process.env.VERCEL;
  const priorGrok = process.env.GROK_PROJECT_ID;
  delete process.env.DATABASE_URL;
  delete process.env.VERCEL;
  delete process.env.GROK_PROJECT_ID;
  const { setHaltDirectory, writeHaltFile } = await import("./halt-file.ts");
  const dir = mkdtempSync(join(tmpdir(), "mind-pc-vision-halt-"));
  setHaltDirectory(dir);
  t.after(() => {
    globalThis.fetch = origFetch;
    if (prior === undefined) delete process.env.XAI_API_KEY; else process.env.XAI_API_KEY = prior;
    if (priorDb === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = priorDb;
    if (priorVercel === undefined) delete process.env.VERCEL; else process.env.VERCEL = priorVercel;
    if (priorGrok === undefined) delete process.env.GROK_PROJECT_ID; else process.env.GROK_PROJECT_ID = priorGrok;
    rmSync(dir, { recursive: true, force: true });
  });
  const { sharedIntegrationCircuits } = await import("./integration-resilience.ts");
  const owner = "pc-vision-halt-owner";
  const key = `owner:${owner}:vision:screenshot`;
  let now = Date.now() + 7 * 60_000;
  const priorOptions = (sharedIntegrationCircuits as unknown as { options: unknown }).options;
  (sharedIntegrationCircuits as unknown as { options: unknown }).options = { now: () => now, failureThreshold: 1, cooldownMs: 5_000 };
  try {
    sharedIntegrationCircuits.reset();
    // Open the breaker with a 503, then advance past the cooldown into a half-open trial.
    let calls = 0;
    globalThis.fetch = (async () => { calls++; return new Response("{}", { status: 503 }); }) as unknown as typeof fetch;
    await ownerScreenshotReader(owner)(Buffer.from("png"));
    assert.equal(sharedIntegrationCircuits.snapshot(key)?.state, "open");
    now = Date.parse(sharedIntegrationCircuits.snapshot(key)?.openUntil ?? "") + 1;
    // Emergency stop is on: the resource governor blocks before any fetch.
    writeHaltFile(owner, true);
    const before = calls;
    const text = await ownerScreenshotReader(owner)(Buffer.from("png"));
    assert.match(text, /Emergency stop/i);
    assert.equal(calls, before, "a blocked dispatch sends no request");
    assert.equal(sharedIntegrationCircuits.snapshot(key)?.state, "closed", "a local policy block must release the half-open trial lease");
  } finally {
    (sharedIntegrationCircuits as unknown as { options: unknown }).options = priorOptions;
    sharedIntegrationCircuits.success(key);
  }
});

test("pc vision records an outage when the 2xx body read times out", async (t) => {
  const prior = process.env.XAI_API_KEY;
  process.env.XAI_API_KEY = "xai-testinvalidkey00000000000001";
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
    if (prior === undefined) delete process.env.XAI_API_KEY; else process.env.XAI_API_KEY = prior;
  });
  const { sharedIntegrationCircuits } = await import("./integration-resilience.ts");
  const owner = "pc-vision-timeout-owner";
  const key = `owner:${owner}:vision:screenshot`;
  let now = Date.now() + 7 * 60_000;
  const priorOptions = (sharedIntegrationCircuits as unknown as { options: unknown }).options;
  (sharedIntegrationCircuits as unknown as { options: unknown }).options = { now: () => now, failureThreshold: 1, cooldownMs: 5_000 };
  try {
    sharedIntegrationCircuits.reset();
    globalThis.fetch = (async () => new Response("{}", { status: 503 })) as unknown as typeof fetch;
    await ownerScreenshotReader(owner)(Buffer.from("png"));
    assert.equal(sharedIntegrationCircuits.snapshot(key)?.state, "open");
    now = Date.parse(sharedIntegrationCircuits.snapshot(key)?.openUntil ?? "") + 1;
    globalThis.fetch = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      json: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
    })) as unknown as typeof fetch;
    const text = await ownerScreenshotReader(owner)(Buffer.from("png"));
    assert.match(text, /timed out/i);
    assert.equal(sharedIntegrationCircuits.snapshot(key)?.state, "open", "a body-read timeout must stay an outage");

    now = Date.parse(sharedIntegrationCircuits.snapshot(key)?.openUntil ?? "") + 1;
    const controller = new AbortController();
    globalThis.fetch = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      json: async () => {
        controller.abort(new DOMException("The operation timed out", "TimeoutError"));
        throw new TypeError("The operation was aborted");
      },
    })) as unknown as typeof fetch;
    const normalized = await ownerScreenshotReader(owner, { signal: controller.signal })(Buffer.from("png"));
    assert.match(normalized, /timed out/i);
    assert.equal(sharedIntegrationCircuits.snapshot(key)?.state, "open", "normalized abort reason must reopen the half-open vision circuit");
  } finally {
    (sharedIntegrationCircuits as unknown as { options: unknown }).options = priorOptions;
    sharedIntegrationCircuits.success(key);
  }
});
