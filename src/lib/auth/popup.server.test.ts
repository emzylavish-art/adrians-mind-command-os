import assert from "node:assert/strict";
import { test } from "node:test";
import { handleAuthPopupRequest } from "./popup.server.ts";

const tx = "11111111-1111-4111-8111-111111111111";

test("handleAuthPopupRequest refuses non-http(s) OAuth redirect locations", async () => {
  const res = await handleAuthPopupRequest(
    new Request(`https://app.example/auth/popup?providerId=google&transactionId=${tx}`),
    {
      sessionTokenCookie: "grok-auth.session_token",
      start: async () => new Response(JSON.stringify({ url: "javascript:alert(1)" }), { status: 200 }),
    },
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  const html = await res.text();
  assert.match(html, /oauth_init_invalid_url/);
});

test("handleAuthPopupRequest emits nosniff, no-store, and no-referrer on 302 redirects", async () => {
  const res = await handleAuthPopupRequest(
    new Request(`https://app.example/auth/popup?providerId=google&transactionId=${tx}`),
    {
      sessionTokenCookie: "grok-auth.session_token",
      start: async () => new Response(JSON.stringify({ url: "https://accounts.example/oauth" }), { status: 200 }),
    },
  );
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "https://accounts.example/oauth");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
});
