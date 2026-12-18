import assert from "node:assert/strict";
import test from "node:test";
import { safeAuthErrorDetails } from "./safe-error-log.ts";

test("redacts credentials, bearer tokens, emails and URL query strings", () => {
  const details = safeAuthErrorDetails(new Error("Login failed for alice@example.com Bearer abc.def.ghi token=secret123 api_key=private https://example.test/callback?code=one-time"), "iad1::req-123");
  assert.equal(details.errorName, "Error");
  assert.equal(details.requestId, "iad1::req-123");
  assert.match(details.message, /\[redacted-email\]/);
  assert.match(details.message, /Bearer \[redacted\]/);
  assert.match(details.message, /token=\[redacted\]/);
  assert.match(details.message, /api_key=\[redacted\]/);
  assert.match(details.message, /\[redacted-url\]/);
  assert.doesNotMatch(details.message, /alice@example\.com|secret123|private|one-time|abc\.def\.ghi/);
});

test("preserves safe error codes and caps the diagnostic message", () => {
  const details = safeAuthErrorDetails(Object.assign(new Error("x".repeat(500)), { code: "SESSION_LOOKUP_FAILED" }), "bad request id");
  assert.equal(details.code, "SESSION_LOOKUP_FAILED");
  assert.equal(details.message.length, 240);
  assert.equal(details.requestId, undefined);
});

test("uses a stable fallback for unknown thrown values", () => {
  const details = safeAuthErrorDetails({ message: "database unavailable", code: "invalid value" });
  assert.equal(details.code, "AUTH_HANDLER_FAILURE");
  assert.equal(details.errorName, "UnknownError");
  assert.equal(details.message, "database unavailable");
});


test("redacts camel-case credentials and complete cookie headers", () => {
  const details = safeAuthErrorDetails(new Error("clientSecret=client-secret-value refreshToken=refresh-token-value apiKey=api-key-value Set-Cookie: session=abc123; refresh=def456; HttpOnly Cookie: a=b; c=d"));
  assert.match(details.message, /clientSecret=\[redacted\]/);
  assert.match(details.message, /refreshToken=\[redacted\]/);
  assert.match(details.message, /apiKey=\[redacted\]/);
  assert.doesNotMatch(details.message, /client-secret-value|refresh-token-value|api-key-value|abc123|def456|a=b|c=d/);
});

test("redacts recognizable provider keys and private-key blocks", () => {
  const details = safeAuthErrorDetails(new Error("keys sk-proj-123456789012345678901234 ghp_123456789012345678901234 xoxb-12345678901234567890 and -----BEGIN PRIVATE KEY-----\nprivate-key-material\n-----END PRIVATE KEY-----"));
  assert.doesNotMatch(details.message, /sk-proj-|ghp_|xoxb-|private-key-material/);
  assert.match(details.message, /\[redacted-secret\]/);
  assert.match(details.message, /\[redacted-private-key\]/);
});


test("redacts database URL userinfo and auth/csrf token fields", () => {
  const details = safeAuthErrorDetails(new Error("connect postgres://db-user:db-password@db.example.test:5432/app authToken=auth-token-value csrfToken=csrf-token-value"));
  assert.match(details.message, /postgres:\/\/\[redacted\]@db\.example\.test/);
  assert.match(details.message, /authToken=\[redacted\]/);
  assert.match(details.message, /csrfToken=\[redacted\]/);
  assert.doesNotMatch(details.message, /db-user|db-password|auth-token-value|csrf-token-value/);
});
