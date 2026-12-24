import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { resolveOAuthAccessToken } from "./token-refresh.ts";
import { tokenExpiresAt } from "./token-expiry.ts";
import { clearConnection, getAccessToken, getRefreshToken, readConnection, readLocalOAuthRecovery, saveLocalOAuthRecovery, setConnectorDirectory, storeAccessToken } from "./store.ts";
import { connectionStatus, disconnectProvider, revocationSucceeded } from "./oauth-provider.ts";
import { getProvider } from "./providers.ts";

const env = { clientId: "fixture-client", clientSecret: "fixture-secret", tokenUrl: "https://fixture.invalid/token", redirectUri: "https://fixture.invalid/callback", revokeUrl: "https://fixture.invalid/revoke" };
function setup() {
  setConnectorDirectory(mkdtempSync(join(tmpdir(), "c2-oauth-")));
  process.env.CONNECTOR_TOKEN_SECRET = "fixture-only-secret";
}
const reply = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => "" });

test("expired token renews once, retains exact account and rotates encrypted refresh token", async () => {
  setup();
  const original = storeAccessToken({ ownerId: "owner", connector: "google_drive", accessToken: "old-access", refreshToken: "old-refresh", accountLabel: "fixture@example.invalid", expiresAt: new Date(0).toISOString(), scopes: "drive.readonly" });
  let calls = 0;
  const fetch = async (_url: string, init?: RequestInit) => {
    calls++;
    assert.equal(new URLSearchParams(String(init?.body)).get("grant_type"), "refresh_token");
    return reply({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600, scope: "drive.readonly" });
  };
  const first = await resolveOAuthAccessToken({ ownerId: "owner", connector: "google_drive", env, fetch, now: 10_000 });
  assert.equal(first.ok, true);
  assert.equal(getAccessToken("owner", "google_drive"), "new-access");
  assert.equal(getRefreshToken("owner", "google_drive"), "new-refresh");
  const saved = readConnection("owner", "google_drive")!;
  assert.equal(saved.accountLabel, original.accountLabel);
  assert.equal(saved.connectedAt, original.connectedAt);
  assert.doesNotMatch(saved.accessTokenEnc, /new-access/);
  await resolveOAuthAccessToken({ ownerId: "owner", connector: "google_drive", env, fetch, now: 11_000 });
  assert.equal(calls, 1);
});

test("oversized OAuth refresh reply is bounded and does not falsely mark the grant revoked", async () => {
  setup();
  storeAccessToken({ ownerId: "owner", connector: "google_drive", accessToken: "old-access", refreshToken: "old-refresh", expiresAt: new Date(0).toISOString(), scopes: "drive.readonly" });
  let reads = 0;
  let canceled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      reads++;
      controller.enqueue(new Uint8Array(reads === 1 ? 128_000 : 1));
      if (reads === 2) controller.enqueue(new Uint8Array(20_000));
    },
    cancel() { canceled = true; },
  });
  const result = await resolveOAuthAccessToken({ ownerId: "owner", connector: "google_drive", env, fetch: async () => new Response(stream, { status: 200 }) as never });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reconnect, false);
  assert.equal(getAccessToken("owner", "google_drive"), "old-access");
  assert.equal(getRefreshToken("owner", "google_drive"), "old-refresh");
  assert.equal(reads, 2);
  assert.equal(canceled, true);
});

test("rejected refresh persists reconnect state and does not loop on subsequent access", async () => {
  setup();
  storeAccessToken({ ownerId: "owner", connector: "notion", workspaceId: "A", accessToken: "old", refreshToken: "refresh", expiresAt: new Date(0).toISOString() });
  let calls = 0;
  const fetch = async () => { calls++; return reply({ error: "invalid_grant", access_token: "must-not-appear" }, 400); };
  const first = await resolveOAuthAccessToken({ ownerId: "owner", connector: "notion", workspaceId: "A", env, fetch });
  assert.equal(first.ok, false);
  if (!first.ok) assert.equal(first.reconnect, true);
  await resolveOAuthAccessToken({ ownerId: "owner", connector: "notion", workspaceId: "A", env, fetch });
  assert.equal(calls, 1);
  const publicStatus = connectionStatus(getProvider("notion"), "owner", env);
  assert.equal(publicStatus.recovery?.status, "reconnect_required");
  assert.doesNotMatch(JSON.stringify(publicStatus), /must-not-appear/);
});

test("disconnect during token refresh cannot recreate the removed grant", async () => {
  setup();
  storeAccessToken({ ownerId: "owner", connector: "gmail", accessToken: "old", refreshToken: "refresh", expiresAt: new Date(0).toISOString() , externalAccountId: "google-A" });
  const result = await resolveOAuthAccessToken({ ownerId: "owner", connector: "gmail", accountId: "google-A", env, fetch: async () => {
    clearConnection("owner", "gmail", undefined, "google-A");
    return reply({ access_token: "late-token", expires_in: 3600 });
  } });
  assert.equal(result.ok, false);
  assert.equal(readConnection("owner", "gmail"), null);
});

test("reconnect to another account while renewal is delayed preserves replacement credentials", async () => {
  setup();
  storeAccessToken({ ownerId: "owner", connector: "gmail", accessToken: "old", refreshToken: "refresh", accountLabel: "A@example.invalid", expiresAt: new Date(0).toISOString() , externalAccountId: "google-A" });
  const result = await resolveOAuthAccessToken({ ownerId: "owner", connector: "gmail", env, fetch: async () => {
    storeAccessToken({ ownerId: "owner", connector: "gmail", accessToken: "replacement", accountLabel: "B@example.invalid" , externalAccountId: "google-B" });
    return reply({ access_token: "late-A-token", expires_in: 3600 });
  } });
  assert.equal(result.ok, true, "the selected A grant remains valid after B is connected");
  if (result.ok) assert.equal(result.token, "late-A-token");
  assert.equal(getAccessToken("owner", "gmail"), "replacement", "A refresh cannot replace active B");
});

test("unconfirmed revocation remains visible after reload without retaining credentials", async () => {
  setup();
  storeAccessToken({ ownerId: "owner", connector: "gmail", accessToken: "to-remove", refreshToken: "also-remove" , externalAccountId: "google-A" });
  const result = await disconnectProvider(getProvider("gmail"), { ownerId: "owner", accountId: "google-A", env, fetch: async () => { throw new Error("fixture network down"); } });
  assert.equal(result.revokeOk, false);
  assert.equal(getAccessToken("owner", "gmail"), null);
  assert.equal(getRefreshToken("owner", "gmail"), null);
  const status = connectionStatus(getProvider("gmail"), "owner", env);
  assert.equal(status.state, "not_connected");
  assert.equal(status.recovery?.status, "revocation_unknown");
  assert.match(status.detail, /account settings/);
  assert.doesNotMatch(JSON.stringify(readLocalOAuthRecovery("owner", "gmail")), /to-remove|also-remove/);
});

test("revocation interprets each provider response contract, not arbitrary HTTP success", async () => {
  assert.equal(await revocationSucceeded("github_basic", reply({}, 204)), true);
  assert.equal(await revocationSucceeded("github_basic", reply({}, 202)), false);
  assert.equal(await revocationSucceeded("form_token", reply({}, 200)), true);
  assert.equal(await revocationSucceeded("notion_basic", reply({}, 200)), true);
  assert.equal(await revocationSucceeded("slack_auth_revoke", reply({ ok: true, revoked: false })), false);
  assert.equal(await revocationSucceeded("slack_auth_revoke", reply({ ok: true, revoked: true })), true);
  assert.equal(await revocationSucceeded("slack_auth_revoke", reply({ ok: false, error: "invalid_auth" })), false);
});

test("expiry parsing does not treat omitted, null or malformed metadata as a valid lifetime", () => {
  for (const value of [undefined, null, "", false, -1, Infinity, "tomorrow"]) assert.equal(tokenExpiresAt(value), undefined);
  assert.equal(tokenExpiresAt("3600", 0), "1970-01-01T01:00:00.000Z");
});


test("account switch before refresh dispatch does not renew or return the replacement account", async () => {
  setup();
  storeAccessToken({ ownerId: "owner", connector: "gmail", accessToken: "old", refreshToken: "refresh-a", accountLabel: "A@example.invalid", expiresAt: new Date(0).toISOString() , externalAccountId: "google-A" });
  let calls = 0;
  const pending = resolveOAuthAccessToken({ ownerId: "owner", connector: "gmail", accountId: "google-A", env, fetch: async () => { calls++; return reply({ access_token: "late-A-token", expires_in: 3600 }); } });
  storeAccessToken({ ownerId: "owner", connector: "gmail", accessToken: "replacement", refreshToken: "refresh-b", accountLabel: "B@example.invalid", expiresAt: new Date(0).toISOString() , externalAccountId: "google-B" });
  const result = await pending;
  assert.equal(result.ok, true, "a previously selected A grant may continue independently of B");
  assert.equal(calls, 1);
  if (result.ok) assert.equal(result.token, "late-A-token");
  assert.equal(getAccessToken("owner", "gmail"), "replacement");
});


test("a fresh connection's successful refresh cannot erase older unresolved revocation", () => {
  setup();
  saveLocalOAuthRecovery("owner", "gmail", { connectionAt: "old-grant", status: "revocation_unknown", detail: "Review the previous account’s app access.", at: "2026-11-26T10:00:00.000Z" });
  saveLocalOAuthRecovery("owner", "gmail", { connectionAt: "new-grant", status: "refreshed", detail: "Authorization renewed.", at: "2026-11-26T10:01:00.000Z" });
  assert.equal(readLocalOAuthRecovery("owner", "gmail")!.status, "revocation_unknown");
  assert.equal(readLocalOAuthRecovery("owner", "gmail", "new-grant")!.status, "refreshed");
  const status = connectionStatus(getProvider("gmail"), "owner", env);
  assert.equal(status.recovery?.status, "revocation_unknown");
});

test("a provider outage during renewal is transient: it does not mark reconnect_required and counts toward the circuit", async () => {
  setup();
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  storeAccessToken({ ownerId: "owner", connector: "gmail", accessToken: "old", refreshToken: "refresh", expiresAt: new Date(0).toISOString(), externalAccountId: "google-fixture-a" });
  let mode: "503" | "ok" = "503";
  let calls = 0;
  const fetch = async () => {
    calls++;
    return mode === "503" ? reply({}, 503) : reply({ access_token: "fresh", expires_in: 3600 });
  };
  let clock = 1_000_000;
  const now = () => clock;
  const circuits = new CircuitRegistry({ now });
  const key = "owner:owner:oauth:gmail";
  for (let i = 0; i < 3; i++) {
    const failed = await resolveOAuthAccessToken({ ownerId: "owner", connector: "gmail", accountId: "google-fixture-a", env, fetch, circuits, circuitKey: key, now: clock });
    assert.equal(failed.ok, false);
    if (!failed.ok) assert.equal(failed.reconnect, false);
  }
  assert.equal(calls, 3);
  assert.equal(circuits.snapshot(key)?.state, "open");
  const paused = await resolveOAuthAccessToken({ ownerId: "owner", connector: "gmail", accountId: "google-fixture-a", env, fetch, circuits, circuitKey: key, now: clock });
  assert.equal(paused.ok, false);
  if (!paused.ok) {
    assert.equal(paused.reconnect, false);
    assert.match(paused.error, /paused after repeated upstream failures/);
  }
  assert.equal(calls, 3);
  assert.equal(connectionStatus(getProvider("gmail"), "owner", env).recovery, undefined);
  // After the cooldown the trial is admitted and a good reply denies nothing.
  clock += 31_000;
  mode = "ok";
  const renewed = await resolveOAuthAccessToken({ ownerId: "owner", connector: "gmail", accountId: "google-fixture-a", env, fetch, circuits, circuitKey: key, now: clock });
  assert.equal(renewed.ok, true, renewed.ok ? "" : renewed.error);
  assert.equal(circuits.snapshot(key)?.state, "closed");
  assert.equal(getAccessToken("owner", "gmail"), "fresh");
});

test("a rejected grant still records reconnect_required and closes the circuit", async () => {
  setup();
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  storeAccessToken({ ownerId: "owner", connector: "gmail", accessToken: "old", refreshToken: "refresh", expiresAt: new Date(0).toISOString(), externalAccountId: "google-fixture-b" });
  const circuits = new CircuitRegistry();
  const key = "owner:owner:oauth:gmail";
  circuits.failure(key, { status: 503 });
  assert.equal(circuits.snapshot(key)?.consecutiveFailures, 1);
  const result = await resolveOAuthAccessToken({
    ownerId: "owner", connector: "gmail", accountId: "google-fixture-b", env, circuits, circuitKey: key,
    fetch: async () => reply({ error: "invalid_grant" }, 400),
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reconnect, true);
  assert.equal(circuits.snapshot(key)?.state, "closed");
  const status = connectionStatus(getProvider("gmail"), "owner", env);
  assert.equal(status.recovery?.status, "reconnect_required");
});

test("an injected fetch never uses the shared circuit unless one is passed", async () => {
  setup();
  storeAccessToken({ ownerId: "owner", connector: "gmail", accessToken: "old", refreshToken: "refresh", expiresAt: new Date(0).toISOString(), externalAccountId: "google-fixture-c" });
  const result = await resolveOAuthAccessToken({ ownerId: "owner", connector: "gmail", accountId: "google-fixture-c", env, fetch: async () => reply({}, 503) });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reconnect, false);
  assert.equal(getAccessToken("owner", "gmail"), "old");
});

test("slack_auth_revoke uses Bearer auth without Notion-Version header", async () => {
  setup();
  storeAccessToken({ ownerId: "owner", connector: "slack", accessToken: "xoxb-fixture-token", accountLabel: "slack-team" });
  const seen: { url?: string; headers?: Record<string, string> } = {};
  const result = await disconnectProvider(getProvider("slack"), {
    ownerId: "owner",
    env,
    fetch: async (url, init) => {
      seen.url = url;
      seen.headers = Object.fromEntries(new Headers(init?.headers).entries());
      return reply({ ok: true, revoked: true }, 200);
    },
  });
  assert.equal(result.revokeOk, true);
  assert.equal(seen.url, env.revokeUrl);
  assert.equal(seen.headers?.authorization, "Bearer xoxb-fixture-token");
  assert.equal(seen.headers?.["notion-version"], undefined);
});

test("a 404 revoke answer closes a half-open revoke breaker instead of holding the lease", async () => {
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  const { oauthExchangeCircuitKey } = await import("./oauth-provider.ts");
  setup();
  let now = 5_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 60_000 });
  const key = oauthExchangeCircuitKey("slack");
  // Open the breaker with a 503 revoke answer.
  storeAccessToken({ ownerId: "owner", connector: "slack", accessToken: "xoxb-seed", accountLabel: "slack-team" });
  const failed = await disconnectProvider(getProvider("slack"), {
    ownerId: "owner", env, circuits,
    fetch: async () => reply({}, 503),
  });
  assert.equal(failed.revokeOk, false);
  assert.equal(circuits.snapshot(key)?.state, "open");
  now += 5_000;
  // The next revoke gets a 404 (token already revoked): the provider is reachable,
  // so the trial must resolve and close the breaker.
  storeAccessToken({ ownerId: "owner", connector: "slack", accessToken: "xoxb-again", accountLabel: "slack-team" });
  const answered = await disconnectProvider(getProvider("slack"), {
    ownerId: "owner", env, circuits,
    fetch: async () => reply({}, 404),
  });
  assert.equal(answered.revokeOk, false);
  assert.equal(circuits.snapshot(key)?.state, "closed");
  assert.equal(circuits.admit(key).allowed, true);
});

test("a local renewal guard releases a half-open trial lease without overwriting a recorded outage", async () => {
  setup();
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  storeAccessToken({ ownerId: "owner", connector: "gmail", accessToken: "old", refreshToken: "refresh", expiresAt: new Date(0).toISOString(), externalAccountId: "google-fixture-c" });
  let clock = 5_000_000;
  const now = () => clock;
  const circuits = new CircuitRegistry({ now, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner:oauth:gmail:guarded";
  const failed = await resolveOAuthAccessToken({ ownerId: "owner", connector: "gmail", accountId: "google-fixture-c", env, fetch: async () => reply({}, 503), circuits, circuitKey: key, now: clock });
  assert.equal(failed.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 6_000;
  // The grant disappears before dispatch: the local guard exits without a reply,
  // so the half-open trial lease must be released rather than leaked.
  const raced = await resolveOAuthAccessToken({
    ownerId: "owner", connector: "gmail", accountId: "google-fixture-c", env, circuits, circuitKey: key, now: clock,
    fetch: async () => {
      clearConnection("owner", "gmail", undefined, "google-fixture-c");
      return reply({ access_token: "late", expires_in: 3600 });
    },
  });
  assert.equal(raced.ok, false);
  assert.notEqual(circuits.snapshot(key)?.state, "open", "the trial lease is resolved, not leaked");
  assert.notEqual(circuits.snapshot(key)?.state, "half-open", "the trial lease is resolved, not leaked");
});

test("a 2xx token body-read timeout during renewal records an outage instead of a rejection", async () => {
  setup();
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  storeAccessToken({ ownerId: "owner", connector: "gmail", accessToken: "old", refreshToken: "refresh", expiresAt: new Date(0).toISOString(), externalAccountId: "google-fixture-t" });
  let clock = 9_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner:oauth:gmail:timeout";
  const failing = async () => reply({}, 503);
  const timedOut = async () => ({
    ok: true, status: 200, headers: new Headers(),
    json: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
    text: async () => "",
  });
  const first = await resolveOAuthAccessToken({ ownerId: "owner", connector: "gmail", accountId: "google-fixture-t", env, fetch: failing, circuits, circuitKey: key, now: clock });
  assert.equal(first.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 6_000;
  const timedOutResult = await resolveOAuthAccessToken({ ownerId: "owner", connector: "gmail", accountId: "google-fixture-t", env, fetch: timedOut, circuits, circuitKey: key, now: clock });
  assert.equal(timedOutResult.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "open", "a renewal body-read timeout must stay an outage");
});

test("a normalized renewal body abort with TimeoutError reason stays transient", async () => {
  setup();
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  storeAccessToken({ ownerId: "owner", connector: "gmail", accessToken: "old", refreshToken: "refresh", expiresAt: new Date(0).toISOString(), externalAccountId: "google-fixture-tn" });
  let clock = 10_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner:oauth:gmail:normalized-timeout";
  const failing = async () => reply({}, 503);
  await resolveOAuthAccessToken({ ownerId: "owner", connector: "gmail", accountId: "google-fixture-tn", env, fetch: failing, circuits, circuitKey: key, now: clock });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 6_000;
  const controller = new AbortController();
  const normalizedAbort = async () => ({
    ok: true, status: 200, headers: new Headers(),
    json: async () => {
      controller.abort(new DOMException("The operation timed out", "TimeoutError"));
      throw new TypeError("The operation was aborted");
    }, text: async () => "",
  });
  const result = await resolveOAuthAccessToken({
    ownerId: "owner", connector: "gmail", accountId: "google-fixture-tn", env,
    fetch: normalizedAbort, circuits, circuitKey: key, now: clock, signal: controller.signal,
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reconnect, false, "a deadline timeout must not mark a rotating refresh grant as revoked");
  assert.equal(circuits.snapshot(key)?.state, "open", "normalized timeout must reopen the half-open trial");
  assert.notEqual(readLocalOAuthRecovery("owner", "gmail")?.status, "reconnect_required");
});

test("a Slack revoke body-read timeout records an outage instead of a reachable answer", async () => {
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  const { oauthExchangeCircuitKey } = await import("./oauth-provider.ts");
  setup();
  let now = 11_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 60_000 });
  const key = oauthExchangeCircuitKey("slack");
  storeAccessToken({ ownerId: "owner", connector: "slack", accessToken: "xoxb-seed", accountLabel: "slack-team" });
  const failed = await disconnectProvider(getProvider("slack"), { ownerId: "owner", env, circuits, fetch: async () => reply({}, 503) });
  assert.equal(failed.revokeOk, false);
  assert.equal(circuits.snapshot(key)?.state, "open");
  now += 5_000;
  storeAccessToken({ ownerId: "owner", connector: "slack", accessToken: "xoxb-again", accountLabel: "slack-team" });
  const timedOut = async () => ({
    ok: true, status: 200,
    json: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
    text: async () => "",
  });
  const answer = await disconnectProvider(getProvider("slack"), { ownerId: "owner", env, circuits, fetch: timedOut });
  assert.equal(answer.revokeOk, false);
  assert.equal(circuits.snapshot(key)?.state, "open", "a revoke body-read timeout must stay an outage");
});
