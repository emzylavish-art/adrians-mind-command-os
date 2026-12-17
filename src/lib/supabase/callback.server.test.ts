import assert from "node:assert/strict";
import { test } from "node:test";
import { handleAuthCallback } from "./callback.server.ts";

test("handleAuthCallback sets no-store, nosniff, and no-referrer on OAuth error redirects", async () => {
  const res = await handleAuthCallback(
    new Request("https://app.example/auth/callback?error=access_denied&next=//evil.example"),
  );
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  const loc = new URL(res.headers.get("location") ?? "");
  assert.equal(loc.origin, "https://app.example");
  assert.equal(loc.pathname, "/login");
  assert.equal(loc.searchParams.get("next"), "/dashboard");
});
