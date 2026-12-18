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
