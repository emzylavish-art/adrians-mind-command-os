import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setConnectorDirectory, storeAccessToken, toPublic } from "./store.ts";
import { connectionStatus } from "./oauth-provider.ts";
import { getProvider } from "./providers.ts";

const env = {
  clientId: "fixture-client",
  clientSecret: "fixture-secret",
  tokenUrl: "https://fixture.invalid/token",
  redirectUri: "https://fixture.invalid/callback",
  revokeUrl: "https://fixture.invalid/revoke",
};

function setup() {
  setConnectorDirectory(mkdtempSync(join(tmpdir(), "c2-status-evidence-")));
  process.env.CONNECTOR_TOKEN_SECRET = "fixture-only-secret";
  delete process.env.DATABASE_URL;
}

test("local-FS connection status now carries scope and expiry evidence", () => {
  setup();
  const future = new Date(Date.now() + 3600_000).toISOString();
  storeAccessToken({
    ownerId: "owner",
    connector: "gmail",
    accessToken: "fixture-access",
    refreshToken: "fixture-refresh",
    externalAccountId: "gmail-fixture-account-1",
    accountLabel: "fixture@example.invalid",
    scopes: "gmail.readonly gmail.send",
    expiresAt: future,
    scopeEvidence: "provider",
  });
  const status = connectionStatus(getProvider("gmail"), "owner", env);
  assert.equal(status.state, "connected");
  assert.deepEqual(status.scopes, ["gmail.readonly", "gmail.send"]);
  assert.equal(status.expiresAt, future);
  assert.equal(status.scopeEvidence, "provider");
  assert.equal(status.authorization, "saved");
  assert.doesNotMatch(JSON.stringify(status), /fixture-access|fixture-refresh/);
});

test("a recorded past expiry is reported as expired without dropping the saved grant", () => {
  setup();
  storeAccessToken({
    ownerId: "owner",
    connector: "google_calendar",
    accessToken: "fixture-access",
    refreshToken: "fixture-refresh",
    scopes: "calendar.readonly",
    expiresAt: new Date(Date.now() - 60_000).toISOString(),
  });
  const status = connectionStatus(getProvider("google_calendar"), "owner", env);
  assert.equal(status.authorization, "expired");
  assert.equal(status.state, "connected");
  assert.match(status.detail, /reached its recorded expiry/);
});

test("missing scope evidence falls back to requested or unknown instead of guessing", () => {
  setup();
  storeAccessToken({
    ownerId: "owner",
    connector: "github",
    accessToken: "fixture-access",
    scopes: "repo read:user",
  });
  const withScopes = connectionStatus(getProvider("github"), "owner", env);
  assert.equal(withScopes.scopeEvidence, "requested");
  assert.deepEqual(withScopes.scopes, ["repo", "read:user"]);

  storeAccessToken({
    ownerId: "owner",
    connector: "slack",
    accessToken: "fixture-access",
  });
  const withoutScopes = connectionStatus(getProvider("slack"), "owner", env);
  assert.equal(withoutScopes.scopeEvidence, "unknown");
  assert.equal(withoutScopes.scopes, undefined);
  assert.equal(withoutScopes.authorization, "saved");
  assert.equal(withoutScopes.expiresAt, undefined);
});

test("unparseable expiry strings are never reported as expired", () => {
  setup();
  const connected = toPublic(
    "gmail",
    {
      connector: "gmail",
      ownerId: "owner",
      accessTokenEnc: "ciphertext",
      connectedAt: "2026-12-01T00:00:00.000Z",
      expiresAt: "not-a-timestamp",
      scopes: "gmail.readonly",
      scopeEvidence: "requested",
    },
    true,
  );
  assert.equal(connected.authorization, "saved");
  assert.equal(connected.expiresAt, "not-a-timestamp");
  assert.doesNotMatch(connected.detail, /expiry/);
});

test("scope lists are bounded, deduplicated and control-character free", () => {
  setup();
  const raw = ["gmail.readonly", "gmail.readonly", "gmail\n.send", "calendar"]
    .concat(Array.from({ length: 80 }, (_, index) => `scope.${index}`))
    .join(" ");
  const status = toPublic(
    "gmail",
    {
      connector: "gmail",
      ownerId: "owner",
      accessTokenEnc: "ciphertext",
      connectedAt: "2026-12-01T00:00:00.000Z",
      scopes: raw,
    },
    true,
  );
  assert.ok(status.scopes);
  assert.ok(status.scopes!.length <= 64);
  assert.equal(new Set(status.scopes).size, status.scopes!.length);
  assert.equal(status.scopes!.some((scope) => /[\p{Cc}]/u.test(scope)), false);
  assert.equal(status.scopes!.includes("gmail.readonly"), true);
});

test("not_configured and not_connected statuses never fabricate expiry evidence", () => {
  setup();
  const notConnected = connectionStatus(getProvider("vercel"), "owner", env);
  assert.equal(notConnected.state, "not_connected");
  assert.equal(notConnected.authorization, undefined);
  assert.equal(notConnected.scopes, undefined);
  const notConfigured = connectionStatus(getProvider("vercel"), "owner", {});
  assert.equal(notConfigured.state, "not_configured");
  assert.equal(notConfigured.authorization, undefined);
});
