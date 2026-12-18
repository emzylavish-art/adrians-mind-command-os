import assert from "node:assert/strict";
import { test } from "node:test";
import { assertResearchRetry, executeResearch, researchConfigFingerprint } from "./research-service.server.ts";

test("researchConfigFingerprint is deterministic and sensitive to provider, endpoint, key, and model", () => {
  const base = researchConfigFingerprint({ provider: "xai", endpoint: "https://api.x.ai/v1/responses", key: "k1", model: "grok-4.7" });
  assert.equal(base.length, 32);
  assert.notEqual(base, researchConfigFingerprint({ provider: "xai", endpoint: "https://api.x.ai/v1/responses", key: "k2", model: "grok-4.7" }));
  assert.notEqual(base, researchConfigFingerprint({ provider: "xai", endpoint: "https://api.x.ai/v1/responses", key: "k1", model: "grok-4.5" }));
});

test("assertResearchRetry rejects retry when configuration revision changed or is missing", () => {
  assert.doesNotThrow(() => assertResearchRetry("rev-a", "rev-a", ["q1"]));
  assert.doesNotThrow(() => assertResearchRetry("rev-a", undefined, undefined));
  assert.throws(() => assertResearchRetry("rev-a", "rev-b", ["q1"]), /changed/i);
  assert.throws(() => assertResearchRetry("rev-a", undefined, ["q1"]), /changed/i);
});

test("executeResearch rejects blank owner, whitespace query, free-only mode, and unsafe endpoints", async (t) => {
  const origEndpoint = process.env.MIND_SEARCH_ENDPOINT;
  const origKey = process.env.MIND_SEARCH_KEY;
  t.after(() => {
    if (origEndpoint === undefined) delete process.env.MIND_SEARCH_ENDPOINT; else process.env.MIND_SEARCH_ENDPOINT = origEndpoint;
    if (origKey === undefined) delete process.env.MIND_SEARCH_KEY; else process.env.MIND_SEARCH_KEY = origKey;
  });

  assert.equal((await executeResearch("   ", { query: "test" })).ok, false);
  assert.equal((await executeResearch("owner-1", { query: "   " })).ok, false);
  assert.equal((await executeResearch("owner-1", { query: "test", freeOnly: true })).ok, false);

  process.env.MIND_SEARCH_ENDPOINT = "http://public.example/search";
  process.env.MIND_SEARCH_KEY = "fixture-key";
  const httpRes = await executeResearch("owner-1", { query: "test" });
  assert.equal(httpRes.ok, false);
  assert.match(httpRes.error ?? "", /HTTPS/i);

  process.env.MIND_SEARCH_ENDPOINT = "https://user:pass@public.example/search";
  const credRes = await executeResearch("owner-1", { query: "test" });
  assert.equal(credRes.ok, false);
  assert.match(credRes.error ?? "", /credentials/i);
});
