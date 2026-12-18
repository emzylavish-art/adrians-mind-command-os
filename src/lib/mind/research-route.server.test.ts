import assert from "node:assert/strict";
import { test } from "node:test";
import { researchRouteIdentity } from "./research-route.server.ts";

test("researchRouteIdentity hashes endpoint, key, provider, and model without leaking secrets", () => {
  const a = researchRouteIdentity({
    provider: "configured-search",
    endpoint: "https://search.example/v1?token=top-secret-endpoint",
    key: "sk-super-secret-key",
    strategy: "multi_query",
  });
  const b = researchRouteIdentity({
    provider: "configured-search",
    endpoint: "https://search.example/v1?token=top-secret-endpoint",
    key: "sk-different-key",
    strategy: "multi_query",
  });
  const c = researchRouteIdentity({
    provider: "xai",
    endpoint: "https://api.x.ai/v1/responses",
    key: "sk-super-secret-key",
    strategy: "single_query",
    model: "grok-4.7",
  });

  assert.equal(a.id, "configured-search");
  assert.equal(a.label, "Configured search service");
  assert.equal(a.strategy, "multi_query");
  assert.equal("model" in a, false);
  assert.match(a.routeFingerprint, /^[a-f0-9]{64}$/);
  assert.notEqual(a.routeFingerprint, b.routeFingerprint);
  assert.equal(c.label, "xAI web search");
  assert.equal(c.model, "grok-4.7");
  assert.doesNotMatch(JSON.stringify(a), /top-secret|super-secret|search\.example/);
});
