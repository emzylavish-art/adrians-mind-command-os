import assert from "node:assert/strict";
import test from "node:test";
import { safeAuthErrorDetails } from "./safe-error-log";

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
