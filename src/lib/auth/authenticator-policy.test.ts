import assert from "node:assert/strict";
import test from "node:test";
import { authenticatorAccess } from "./authenticator-policy.ts";

const owner = { canonicalUserId: "owner-1", sessionUserId: "owner-1", freshSession: true };
const statusOf = (decision: ReturnType<typeof authenticatorAccess>) => decision.allowed ? null : decision.status;

test("only Better Auth's short-lived second-factor flow may verify codes without a canonical app session", () => {
  assert.deepEqual(authenticatorAccess({ action: "verify-totp", canonicalUserId: null, sessionUserId: null, freshSession: false }), { allowed: true });
  assert.deepEqual(authenticatorAccess({ action: "verify-backup-code", canonicalUserId: null, sessionUserId: null, freshSession: false }), { allowed: true });
  assert.deepEqual(authenticatorAccess({ action: "enable", canonicalUserId: null, sessionUserId: null, freshSession: false }), {
    allowed: false, status: 401, message: "Sign in with the account that owns this authenticator.",
  });
});

test("an unscoped second-factor challenge is blocked when another app session is present", () => {
  for (const action of ["verify-totp", "verify-backup-code"] as const) {
    assert.equal(statusOf(authenticatorAccess({ action, canonicalUserId: null, sessionUserId: "other-owner", freshSession: true })), 401);
  }
});

test("authenticator changes require a matching canonical owner and a fresh session", () => {
  assert.deepEqual(authenticatorAccess({ action: "enable", ...owner }), { allowed: true });
  assert.deepEqual(authenticatorAccess({ action: "disable", ...owner }), { allowed: true });
  assert.equal(statusOf(authenticatorAccess({ action: "enable", ...owner, sessionUserId: "another-owner" })), 401);
  assert.equal(statusOf(authenticatorAccess({ action: "disable", ...owner, freshSession: false })), 403);
  assert.equal(statusOf(authenticatorAccess({ action: "verify-totp", ...owner, freshSession: false })), 403);
});

test("backup codes are reserved for sign-in and cannot be consumed from an authenticated account session", () => {
  assert.deepEqual(authenticatorAccess({ action: "verify-backup-code", ...owner }), {
    allowed: false, status: 409, message: "Sign out before using a recovery code to sign in.",
  });
  assert.deepEqual(authenticatorAccess({ action: "verify-totp", ...owner }), { allowed: true });
});

test("unsupported authenticator actions fail closed", () => {
  assert.equal(statusOf(authenticatorAccess({ action: "regenerate-backup-codes", ...owner })), 404);
  assert.equal(statusOf(authenticatorAccess({ action: undefined, ...owner })), 404);
});
