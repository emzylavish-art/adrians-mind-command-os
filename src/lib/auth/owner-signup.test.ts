import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isPrimaryOwner } from "../mind/workspace.ts";
import {
  OWNER_SIGNUP_EMAIL,
  OWNER_SIGNUP_REJECTION,
  GOOGLE_SIGNUP_ALLOWLIST,
  X_SIGNUP_ALLOWLIST,
  allowUserCreate,
  decidePublicEmailSignup,
  isEmailSignupPath,
  isFederatedCreatePath,
  isOwnerSignupEmail,
  localFixtureSignupAllowed,
  publicEmailSignupAllowed,
} from "./owner-signup.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const hosted = { VERCEL: "1", DATABASE_URL: "postgres://example", NODE_ENV: "production" } as NodeJS.ProcessEnv;
const fixture = { NODE_ENV: "development" } as NodeJS.ProcessEnv;

test("the signup owner is the same address as the workspace owner", () => {
  assert.equal(isOwnerSignupEmail(OWNER_SIGNUP_EMAIL), isPrimaryOwner(OWNER_SIGNUP_EMAIL));
  assert.equal(isOwnerSignupEmail(" stranger@example.com "), false);
  assert.equal(isOwnerSignupEmail("Emzylavish@gmail.com"), true);
  assert.equal(isPrimaryOwner("Emzylavish@gmail.com"), true);
});

test("public email sign-up rejects every non-owner address and still allows the owner", () => {
  const stranger = decidePublicEmailSignup({
    method: "POST", pathname: "/api/auth/sign-up/email", email: "fixture@example.test", hostname: "adrians-mind.vercel.app", env: hosted,
  });
  assert.deepEqual(stranger, { action: "reject", status: 403, message: OWNER_SIGNUP_REJECTION });
  const owner = decidePublicEmailSignup({
    method: "POST", pathname: "/api/auth/sign-up/email", email: "  " + OWNER_SIGNUP_EMAIL + " ", hostname: "adrians-mind.vercel.app", env: hosted,
  });
  assert.equal(owner.action, "allow");
  const missing = decidePublicEmailSignup({
    method: "POST", pathname: "/api/auth/sign-up/email/", email: null, hostname: "adrians-mind.vercel.app", env: hosted,
  });
  assert.equal(missing.action, "reject");
});

test("sign-in and password recovery are not sign-up decisions", () => {
  for (const pathname of ["/api/auth/sign-in/email", "/api/auth/request-password-reset", "/api/auth/reset-password", "/api/auth/callback/grok-x"]) {
    assert.equal(isEmailSignupPath(pathname), false);
    assert.equal(decidePublicEmailSignup({
      method: "POST", pathname, email: "stranger@example.test", hostname: "adrians-mind.vercel.app", env: hosted,
    }).action, "ignore");
  }
  const unknown = decidePublicEmailSignup({
    method: "POST", pathname: "/api/auth/sign-up/other", email: OWNER_SIGNUP_EMAIL, hostname: "adrians-mind.vercel.app", env: hosted,
  });
  assert.equal(unknown.action, "reject");
  if (unknown.action === "reject") assert.equal(unknown.status, 404);
});

test("a hosted runtime cannot use a loopback-looking URL to create a stranger", () => {
  assert.equal(localFixtureSignupAllowed("127.0.0.1", hosted), false);
  assert.equal(publicEmailSignupAllowed({ email: "fixture@example.test", hostname: "127.0.0.1", env: hosted }), false);
  assert.equal(localFixtureSignupAllowed("localhost", fixture), true);
  assert.equal(localFixtureSignupAllowed("203.0.113.8", fixture), false);
});

test("the user-create hook refuses public email sign-up and other first-time federated creates", () => {
  assert.equal(allowUserCreate({
    email: "stranger@example.test", path: "/sign-up/email", hostname: "adrians-mind.vercel.app", env: hosted,
  }), false);
  assert.equal(allowUserCreate({
    email: OWNER_SIGNUP_EMAIL, path: "/sign-up/email", hostname: "adrians-mind.vercel.app", env: hosted,
  }), true);
  assert.equal(allowUserCreate({
    email: "fixture@example.test", path: "/sign-up/email", hostname: "127.0.0.1", env: fixture,
  }), true);
  assert.equal(isFederatedCreatePath("/callback/:id"), true);
  assert.deepEqual(GOOGLE_SIGNUP_ALLOWLIST, []);
  assert.deepEqual(X_SIGNUP_ALLOWLIST, []);
  assert.equal(allowUserCreate({
    email: OWNER_SIGNUP_EMAIL, path: "/callback/grok-x", hostname: "adrians-mind.vercel.app", env: hosted,
  }), true);
  assert.equal(allowUserCreate({
    email: "owner-on-x@example.test", path: "/callback/grok-x", hostname: "adrians-mind.vercel.app", env: hosted,
  }), false);
  assert.equal(allowUserCreate({
    email: "stranger@example.test", path: "/callback/:id", hostname: "adrians-mind.vercel.app", env: hosted,
  }), false);
  assert.equal(allowUserCreate({
    email: "fixture@example.test", path: "/callback/grok-google", hostname: "127.0.0.1", env: fixture,
  }), true);
  assert.equal(allowUserCreate({ email: "stranger@example.test", path: null, hostname: "adrians-mind.vercel.app", env: hosted }), false);
  assert.equal(decidePublicEmailSignup({
    method: "POST", pathname: "/api/auth/callback/grok-x", email: "stranger@example.test", hostname: "adrians-mind.vercel.app", env: hosted,
  }).action, "ignore");
});

test("the auth route and Better Auth hook both use the owner sign-up gate", () => {
  const route = readFileSync(resolve(root, "src/routes/api/auth/$.ts"), "utf8");
  const server = readFileSync(resolve(root, "src/lib/auth/server.ts"), "utf8");
  const supabase = readFileSync(resolve(root, "src/lib/supabase/actions.ts"), "utf8");
  assert.match(route, /decidePublicEmailSignup\(/);
  assert.match(route, /request\.clone\(\)/);
  assert.match(server, /databaseHooks:\s*\{/);
  assert.match(server, /allowUserCreate\(/);
  assert.match(server, /return false/);
  assert.match(supabase, /isOwnerSignupEmail\(data\.email\)/);
  assert.doesNotMatch(readFileSync(resolve(root, "src/lib/auth/email-password.ts"), "utf8"), /emailAndPasswordEnabled = false/);
});
