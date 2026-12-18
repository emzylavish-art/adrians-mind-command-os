import assert from "node:assert/strict";
import { test } from "node:test";
import { implementedProviderCapabilities, preserveProviderModel, providerRestriction, providerRetryAt } from "./provider-lifecycle.ts";
import { customProviderBlockReason, NEMOTRON_FREE_MODEL } from "./provider-catalog.ts";

test("catalog refresh preserves a disappeared selected model until explicit selection", () => {
  assert.deepEqual(preserveProviderModel("chosen", ["other"]), { model: "chosen", available: false });
  assert.deepEqual(preserveProviderModel("", ["first"]), { model: "first", available: true });
});

test("dead OpenRouter free models auto-recover to Nemotron or the next live free model", () => {
  const dead = "meta/muse-ember-1.1:free";
  assert.deepEqual(
    preserveProviderModel(dead, [NEMOTRON_FREE_MODEL, "other/vendor:free"]),
    { model: NEMOTRON_FREE_MODEL, available: true, recovered: true },
  );
  assert.deepEqual(
    preserveProviderModel(dead, ["other/vendor:free"]),
    { model: "other/vendor:free", available: true, recovered: true },
  );
  // Still-listed free selection is kept as-is.
  assert.deepEqual(
    preserveProviderModel(NEMOTRON_FREE_MODEL, [NEMOTRON_FREE_MODEL]),
    { model: NEMOTRON_FREE_MODEL, available: true },
  );
});

test("billing and throttling have different explicit recovery contracts", () => {
  const now = Date.parse("2026-01-01T00:00:00Z");
  assert.equal(providerRestriction(402), "billing_required"); assert.equal(providerRestriction(429), "rate_limited");
  assert.equal(providerRetryAt("120", now), "2026-01-01T00:02:00.000Z");
  assert.match(customProviderBlockReason({ hasKey: true, status: "billing_required" })!, /billing/i);
  assert.equal(customProviderBlockReason({ hasKey: true, status: "rate_limited", retryAt: "2020-01-01T00:00:00Z" }), null);
  assert.equal(customProviderBlockReason({ hasKey: true, status: "rate_limited", retryAt: "2099-01-01T00:00:00Z", rateLimitedModel: "one", model: "two" }), null);
});

test("text answers do not imply speech, vision, or successful inference", () => {
  assert.equal(implementedProviderCapabilities("generativelanguage.googleapis.com").answer, "implemented");
  assert.equal(implementedProviderCapabilities("generativelanguage.googleapis.com").speech, "not_wired");
  assert.equal(implementedProviderCapabilities("custom.example").speech, "unknown");
});
