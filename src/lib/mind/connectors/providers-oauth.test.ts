import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  buildConnectorAuthorizeUrl,
  connectorConnectionStatus,
  disconnectConnector,
  exchangeConnectorCode,
} from "./connector-oauth.ts";
import { getProvider } from "./providers.ts";
import { getAccessToken, readConnection, setConnectorDirectory } from "./store.ts";
import { providerConfigured } from "./oauth-provider.ts";
import { resolveGoogleDriveAccessToken } from "./drive-token.ts";

const connectors = ["gmail", "google_calendar", "google_drive", "slack", "github"] as const;

describe("oauth providers beyond notion", () => {
  for (const connector of connectors) {
    describe(connector, () => {
      it("reports not_configured when env is missing", () => {
        const provider = getProvider(connector);
        assert.equal(providerConfigured(provider.readEnv({})), false);
        setConnectorDirectory(mkdtempSync(join(tmpdir(), `mind-oauth-${connector}-`)));
        const status = connectorConnectionStatus(connector, "owner", {});
        assert.equal(status.state, "not_configured");
        assert.match(status.detail, /not configured/i);
      });

      it("builds authorize URL with state (and PKCE when supported)", () => {
        setConnectorDirectory(mkdtempSync(join(tmpdir(), `mind-oauth-${connector}-`)));
        const provider = getProvider(connector);
        const env = {
          clientId: "client-id",
          clientSecret: "client-secret",
          redirectUri: `http://127.0.0.1:8099/api/mind/oauth/${connector}/callback`,
          authorizeUrl: provider.defaults.authorizeUrl,
          tokenUrl: "http://mock/token",
          revokeUrl: provider.defaults.revokeUrl || "http://mock/revoke",
        };
        const started = buildConnectorAuthorizeUrl(connector, { ownerId: "owner", env });
        assert.equal(started.ok, true);
        if (!started.ok) return;
        const url = new URL(started.url);
        assert.equal(url.searchParams.get("client_id"), "client-id");
        assert.equal(url.searchParams.get("response_type"), "code");
        assert.equal(url.searchParams.get("state"), started.state);
        assert.equal(url.searchParams.get("redirect_uri"), env.redirectUri);
        if (provider.pkce) {
          assert.ok(url.searchParams.get("code_challenge"));
          assert.equal(url.searchParams.get("code_challenge_method"), "S256");
        }
        if (provider.scopes.length) {
          assert.ok(url.searchParams.get("scope"));
        }
      });

      it("exchanges code via mock token endpoint, stores encrypted, never leaks token", async () => {
        setConnectorDirectory(mkdtempSync(join(tmpdir(), `mind-oauth-${connector}-`)));
        process.env.CONNECTOR_TOKEN_SECRET = "test-secret-for-unit";
        const provider = getProvider(connector);
        const env = {
          clientId: "client-id",
          clientSecret: "client-secret",
          redirectUri: `http://127.0.0.1:8099/api/mind/oauth/${connector}/callback`,
          authorizeUrl: provider.defaults.authorizeUrl,
          tokenUrl: "http://mock/token",
          revokeUrl: "http://mock/revoke",
        };
        const started = buildConnectorAuthorizeUrl(connector, { ownerId: "owner", env });
        assert.equal(started.ok, true);
        if (!started.ok) return;

        const fetchMock = async (url: string, init?: RequestInit) => {
          if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
            return {
              ok: true,
              status: 200,
              json: async () => ({ sub: "google-subject-fixture", email: "owner@example.test" }),
              text: async () => "",
            };
          }
          const body = String(init?.body || "");
          assert.match(body, /grant_type=authorization_code/);
          assert.match(body, /code=auth-code/);
          if (provider.pkce) assert.match(body, /code_verifier=/);
          let payload: Record<string, unknown> = {
            access_token: `secret-${connector}-token`,
            token_type: "bearer",
            scope: provider.scopes.join(" "),
          };
          if (connector === "slack") {
            payload = {
              ok: true,
              access_token: `secret-${connector}-token`,
              token_type: "bot",
              team: { name: "E2E Slack", id: "T1" },
              authed_user: { id: "U1" },
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => payload,
            text: async () => "",
          };
        };

        const exchanged = await exchangeConnectorCode(connector, {
          code: "auth-code",
          state: started.state,
          env,
          fetch: fetchMock,
        });
        assert.equal(exchanged.ok, true);
        if (!exchanged.ok) return;
        assert.equal(exchanged.public.state, "connected");
        assert.equal(JSON.stringify(exchanged).includes(`secret-${connector}-token`), false);
        const token = getAccessToken("owner", connector);
        assert.equal(token, `secret-${connector}-token`);
        // Dynamic OAuth client metadata belongs only to Hyperbrowser; existing connectors
        // must not require migration 0039 to save or read their grants.
        assert.equal(readConnection("owner", connector)?.clientId, undefined);
        if (connector === "gmail") {
          const status = connectorConnectionStatus("gmail", "owner", env);
          assert.deepEqual(status.accounts?.[0]?.scopes, provider.scopes);
        }

        if (connector === "google_drive") {
          const resolved = resolveGoogleDriveAccessToken("owner");
          assert.equal(resolved.ok, true);
          if (resolved.ok) assert.equal(resolved.token, "secret-google_drive-token");
        }

        let revokeHits = 0;
        const revokeFetch = async (url: string, _init?: RequestInit) => {
          revokeHits += 1;
          assert.match(url, /revoke|token|auth\.revoke/i);
          return {
            ok: true,
            status: 200,
            json: async () => ({ revoked: true }),
            text: async () => "",
          };
        };
        const after = await disconnectConnector(connector, { ownerId: "owner", env, fetch: revokeFetch });
        assert.ok(after.state === "not_connected" || after.state === "not_configured");
        assert.equal(getAccessToken("owner", connector), null);
        assert.ok(revokeHits >= 1);
      });
    });
  }
});

describe("Vercel OAuth client metadata defaults",()=>{
  it("uses the production metadata document, matching callback, resource and PKCE",()=>{
    setConnectorDirectory(mkdtempSync(join(tmpdir(),"mind-oauth-vercel-")));
    const provider=getProvider("vercel");
    const env=provider.readEnv({VERCEL_ENV:"production"});
    assert.equal(env.clientId,"https://adrians-mind.vercel.app/oauth/vercel-client.json");
    assert.equal(env.redirectUri,"https://adrians-mind.vercel.app/api/mind/oauth/vercel/callback");
    assert.equal(providerConfigured(env,provider.tokenAuth),true);
    const started=buildConnectorAuthorizeUrl("vercel",{ownerId:"owner",env});
    assert.equal(started.ok,true);
    if(!started.ok)return;
    const url=new URL(started.url);
    assert.equal(url.origin,"https://vercel.com");
    assert.equal(url.searchParams.get("client_id"),env.clientId);
    assert.equal(url.searchParams.get("redirect_uri"),env.redirectUri);
    assert.equal(url.searchParams.get("resource"),"https://mcp.vercel.com/");
    assert.equal(url.searchParams.get("code_challenge_method"),"S256");
    assert.ok(url.searchParams.get("code_challenge"));
  });
});

describe("oauth token exchange circuit breaker", () => {
  it("resolves a half-open exchange trial on a non-retryable refusal or malformed 2xx body", async () => {
    const { CircuitRegistry } = await import("../integration-resilience.ts");
    const { exchangeAuthorizationCode, buildAuthorizeUrl, oauthExchangeCircuitKey } = await import("./oauth-provider.ts");
    setConnectorDirectory(mkdtempSync(join(tmpdir(), "mind-oauth-trial-")));
    process.env.CONNECTOR_TOKEN_SECRET = "test-secret-for-unit";
    const provider = getProvider("github");
    const env = {
      clientId: "client-id", clientSecret: "client-secret",
      redirectUri: "http://127.0.0.1:8099/api/mind/oauth/github/callback",
      authorizeUrl: provider.defaults.authorizeUrl, tokenUrl: "http://mock/token",
      revokeUrl: provider.defaults.revokeUrl || "http://mock/revoke",
    };
    let clock = 5_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = oauthExchangeCircuitKey("github");
    const failing = async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => "" });
    const stateFor = () => {
      const started = buildAuthorizeUrl(provider, { ownerId: "trial-owner", env });
      assert.equal(started.ok, true);
      return started.ok ? started.state : "";
    };
    await exchangeAuthorizationCode(provider, { code: "c", state: stateFor(), env, fetch: failing as never, circuits });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 6_000;
    const refused = async () => ({ ok: false, status: 400, json: async () => ({ error: "invalid_grant" }), text: async () => "" });
    await exchangeAuthorizationCode(provider, { code: "c", state: stateFor(), env, fetch: refused as never, circuits });
    assert.equal(circuits.snapshot(key)?.state, "closed", "a 400 refusal is an answer, not an outage");
    await exchangeAuthorizationCode(provider, { code: "c", state: stateFor(), env, fetch: failing as never, circuits });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 6_000;
    const malformed = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
    await exchangeAuthorizationCode(provider, { code: "c", state: stateFor(), env, fetch: malformed as never, circuits });
    assert.equal(circuits.snapshot(key)?.state, "closed", "a 2xx body without a token is not an outage");
    // A 2xx token that cannot be stored locally (expired/mismatched claim) is a guard, not an outage.
    await exchangeAuthorizationCode(provider, { code: "c", state: stateFor(), env, fetch: failing as never, circuits });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 6_000;
    const healthy = async () => ({ ok: true, status: 200, json: async () => ({ access_token: "tok-" + Math.random(), token_type: "bearer" }), text: async () => "" });
    // A 2xx token that cannot be encrypted/stored locally is a local guard, not an outage.
    await exchangeAuthorizationCode(provider, { code: "c", state: stateFor(), env, fetch: failing as never, circuits });
    const opened = circuits.snapshot(key);
    assert.equal(opened?.state, "open");
    clock = Date.parse(opened.openUntil ?? new Date(clock).toISOString()) + 1;
    const savedSecret = process.env.CONNECTOR_TOKEN_SECRET;
    delete process.env.CONNECTOR_TOKEN_SECRET;
    try {
      const storageFailed = await exchangeAuthorizationCode(provider, { code: "c", state: stateFor(), env, fetch: healthy as never, circuits });
      assert.equal(storageFailed.ok, false, JSON.stringify(storageFailed));
      assert.equal(circuits.snapshot(key)?.state, "closed", "a local storage failure after a 2xx token releases the trial lease");
    } finally {
      process.env.CONNECTOR_TOKEN_SECRET = savedSecret;
    }
  });

  it("pauses exchanges for a connector after repeated 5xx and recovers after cooldown", async () => {
    const { CircuitRegistry } = await import("../integration-resilience.ts");
    const { exchangeAuthorizationCode, buildAuthorizeUrl, oauthExchangeCircuitKey } = await import("./oauth-provider.ts");
    setConnectorDirectory(mkdtempSync(join(tmpdir(), "mind-oauth-breaker-")));
    process.env.CONNECTOR_TOKEN_SECRET = "test-secret-for-unit";
    const provider = getProvider("github");
    const env = {
      clientId: "client-id", clientSecret: "client-secret",
      redirectUri: "http://127.0.0.1:8099/api/mind/oauth/github/callback",
      authorizeUrl: provider.defaults.authorizeUrl, tokenUrl: "http://mock/token",
      revokeUrl: provider.defaults.revokeUrl || "http://mock/revoke",
    };
    let clock = 2_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    const key = oauthExchangeCircuitKey("github");
    let calls = 0;
    const failFetch = async () => { calls += 1; return { ok: false, status: 503, json: async () => ({}), text: async () => "" }; };
    const started = buildAuthorizeUrl(provider, { ownerId: "breaker-owner", env });
    assert.equal(started.ok, true);
    if (!started.ok) return;
    const first = await exchangeAuthorizationCode(provider, { code: "c", state: started.state, env, fetch: failFetch as never, circuits });
    assert.equal(first.ok, false);
    const restarted = buildAuthorizeUrl(provider, { ownerId: "breaker-owner", env });
    assert.equal(restarted.ok, true);
    if (!restarted.ok) return;
    const second = await exchangeAuthorizationCode(provider, { code: "c", state: restarted.state, env, fetch: failFetch as never, circuits });
    assert.equal(second.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "open");
    const third = buildAuthorizeUrl(provider, { ownerId: "breaker-owner", env });
    assert.equal(third.ok, true);
    if (!third.ok) return;
    const before = calls;
    const paused = await exchangeAuthorizationCode(provider, { code: "c", state: third.state, env, fetch: failFetch as never, circuits });
    assert.equal(paused.ok, false);
    if (!paused.ok) assert.match(paused.error, /paused after repeated upstream failures/);
    assert.equal(calls, before, "no token endpoint request while the breaker is open");
    clock += 6_000;
    const recovered = buildAuthorizeUrl(provider, { ownerId: "breaker-owner", env });
    assert.equal(recovered.ok, true);
    if (!recovered.ok) return;
    const healthy = await exchangeAuthorizationCode(provider, {
      code: "c", state: recovered.state, env, circuits,
      fetch: (async () => ({ ok: true, status: 200, json: async () => ({ access_token: "gho_fixture_token", token_type: "bearer", scope: provider.scopes.join(" ") }), text: async () => "" })) as never,
    });
    assert.equal(healthy.ok, true);
    assert.equal(circuits.snapshot(key)?.state, "closed");
  });
});

describe("oauth token exchange body-read timeout", () => {
  it("records an outage when the 2xx token body read is aborted by our deadline", async () => {
    const { CircuitRegistry } = await import("../integration-resilience.ts");
    const { exchangeAuthorizationCode, buildAuthorizeUrl, oauthExchangeCircuitKey } = await import("./oauth-provider.ts");
    setConnectorDirectory(mkdtempSync(join(tmpdir(), "mind-oauth-timeout-")));
    process.env.CONNECTOR_TOKEN_SECRET = "test-secret-for-unit";
    const provider = getProvider("github");
    const env = {
      clientId: "client-id", clientSecret: "client-secret",
      redirectUri: "http://127.0.0.1:8099/api/mind/oauth/github/callback",
      authorizeUrl: provider.defaults.authorizeUrl, tokenUrl: "http://mock/token",
      revokeUrl: provider.defaults.revokeUrl || "http://mock/revoke",
    };
    let clock = 6_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = oauthExchangeCircuitKey("github");
    const failing = async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => "" });
    const timedOut = async () => ({
      ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
      json: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
      text: async () => "",
    });
    const stateFor = () => {
      const started = buildAuthorizeUrl(provider, { ownerId: "timeout-owner", env });
      assert.equal(started.ok, true);
      return started.ok ? started.state : "";
    };
    await exchangeAuthorizationCode(provider, { code: "c", state: stateFor(), env, fetch: failing as never, circuits });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 6_000;
    await exchangeAuthorizationCode(provider, { code: "c", state: stateFor(), env, fetch: timedOut as never, circuits });
    assert.equal(circuits.snapshot(key)?.state, "open", "a token body-read timeout must stay an outage");
  });
});

it("a normalized OAuth token body abort reopens its half-open circuit", async () => {
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  const { exchangeAuthorizationCode, buildAuthorizeUrl, oauthExchangeCircuitKey } = await import("./oauth-provider.ts");
  setConnectorDirectory(mkdtempSync(join(tmpdir(), "mind-oauth-normalized-timeout-")));
  process.env.CONNECTOR_TOKEN_SECRET = "test-secret-for-unit";
  const provider = getProvider("github");
  const env = {
    clientId: "client-id", clientSecret: "client-secret",
    redirectUri: "http://127.0.0.1:8099/api/mind/oauth/github/callback",
    authorizeUrl: provider.defaults.authorizeUrl, tokenUrl: "http://mock/token",
    revokeUrl: provider.defaults.revokeUrl || "http://mock/revoke",
  };
  let clock = 7_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = oauthExchangeCircuitKey("github");
  const stateFor = () => {
    const started = buildAuthorizeUrl(provider, { ownerId: "normalized-timeout-owner", env });
    assert.equal(started.ok, true);
    return started.ok ? started.state : "";
  };
  await exchangeAuthorizationCode(provider, {
    code: "c", state: stateFor(), env, circuits,
    fetch: (async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => "" })) as never,
  });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 6_000;
  const controller = new AbortController();
  await exchangeAuthorizationCode(provider, {
    code: "c", state: stateFor(), env, circuits, signal: controller.signal,
    fetch: (async () => ({
      ok: true, status: 200, headers: new Headers(),
      json: async () => {
        controller.abort(new DOMException("The operation timed out", "TimeoutError"));
        throw new TypeError("The operation was aborted");
      }, text: async () => "",
    })) as never,
  });
  assert.equal(circuits.snapshot(key)?.state, "open", "a normalized timeout must reopen the half-open token-exchange trial");
});
