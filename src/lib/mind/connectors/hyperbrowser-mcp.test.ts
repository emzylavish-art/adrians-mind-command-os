import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getProvider } from "./providers.ts";
import { CircuitRegistry } from "../integration-resilience.ts";
import {
  HYPERBROWSER_MCP_URL,
  HYPERBROWSER_OAUTH_ISSUER,
  HYPERBROWSER_REGISTRY_PREFIX,
  hyperbrowserAgentInputSchema,
  hyperbrowserMcpRecord,
  hyperbrowserConnectionPrerequisiteProblem,
  hyperbrowserOAuthSchemaReady,
  isHyperbrowserSafeAgentTool,
  hyperbrowserRegistrationCircuitKey,
  registerHyperbrowserOAuthClient,
  safeHyperbrowserAgentArguments,
  safeHyperbrowserApprovedTaskArguments,
} from "./hyperbrowser-mcp.ts";

const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Hyperbrowser migration readiness", () => {
  it("requires both OAuth client ID columns before starting sign-in", () => {
    assert.equal(hyperbrowserOAuthSchemaReady([
      { table_name: "mind_oauth_connections", column_name: "oauth_client_id" },
      { table_name: "mind_oauth_pending", column_name: "oauth_client_id" },
    ]), true);
    assert.equal(hyperbrowserOAuthSchemaReady([
      { table_name: "mind_oauth_connections", column_name: "oauth_client_id" },
    ]), false);
    assert.equal(hyperbrowserOAuthSchemaReady([]), false);
  });
});

describe("Hyperbrowser production prerequisites", () => {
  it("requires durable Postgres on serverless and a stable encrypted token store", () => {
    assert.match(hyperbrowserConnectionPrerequisiteProblem({
      serverless: true, durableDatabase: false, encryptedTokenStore: true,
    }) ?? "", /durable Postgres/i);
    assert.match(hyperbrowserConnectionPrerequisiteProblem({
      serverless: true, durableDatabase: true, encryptedTokenStore: false,
    }) ?? "", /CONNECTOR_TOKEN_SECRET/i);
    assert.equal(hyperbrowserConnectionPrerequisiteProblem({
      serverless: true, durableDatabase: true, encryptedTokenStore: true,
    }), null);
    assert.equal(hyperbrowserConnectionPrerequisiteProblem({
      serverless: false, durableDatabase: false, encryptedTokenStore: true,
    }), null);
  });
});

describe("Hyperbrowser hosted MCP OAuth", () => {
  it("registers a public PKCE client only against the pinned OAuth issuer metadata", async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    const fetchMock = (async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, init });
      if (url.endsWith("/.well-known/oauth-authorization-server")) {
        return response({
          issuer: HYPERBROWSER_OAUTH_ISSUER,
          authorization_endpoint: "https://app.hyperbrowser.ai/oauth/authorize",
          token_endpoint: "https://app.hyperbrowser.ai/oauth/token",
          registration_endpoint: "https://app.hyperbrowser.ai/oauth/reg",
        });
      }
      return response({ client_id: "registered-public-client", token_endpoint_auth_method: "none" }, 201);
    }) as typeof fetch;

    const clientId = await registerHyperbrowserOAuthClient(
      "https://adrians-mind.vercel.app/api/mind/oauth/hyperbrowser/callback",
      fetchMock,
    );

    assert.equal(clientId, "registered-public-client");
    assert.equal(requests.length, 2);
    const registration = JSON.parse(String(requests[1].init?.body));
    assert.equal(registration.token_endpoint_auth_method, "none");
    assert.deepEqual(registration.redirect_uris, ["https://adrians-mind.vercel.app/api/mind/oauth/hyperbrowser/callback"]);
    assert.equal(registration.scope, "mcp:tools");
    assert.deepEqual(registration.grant_types, ["authorization_code", "refresh_token"]);
  });

  it("uses the canonical production callback host and a public PKCE OAuth client", () => {
    const provider = getProvider("hyperbrowser");
    const env = provider.readEnv({
      VERCEL_ENV: "production",
      VERCEL_URL: "deployment-specific-adrian.vercel.app",
    });
    assert.equal(provider.pkce, true);
    assert.equal(provider.tokenAuth, "public");
    assert.equal(provider.resource, HYPERBROWSER_MCP_URL);
    assert.deepEqual(provider.scopes, ["mcp:tools"]);
    assert.equal(env.redirectUri, "https://adrians-mind.vercel.app/api/mind/oauth/hyperbrowser/callback");
    assert.equal(env.clientId, "hyperbrowser-dynamic-registration");
  });

  it("rejects untrusted OAuth metadata and non-HTTPS production callbacks", async () => {
    let registrationAttempted = false;
    const fetchMock = (async (input: URL | RequestInfo) => {
      const url = String(input);
      if (url.endsWith("/.well-known/oauth-authorization-server")) {
        return response({
          issuer: "https://attacker.example/oauth",
          authorization_endpoint: "https://attacker.example/authorize",
          token_endpoint: "https://attacker.example/token",
          registration_endpoint: "https://attacker.example/register",
        });
      }
      registrationAttempted = true;
      return response({ client_id: "bad" }, 201);
    }) as typeof fetch;
    await assert.rejects(
      () => registerHyperbrowserOAuthClient("https://adrians-mind.vercel.app/callback", fetchMock),
      /did not match its trusted issuer/i,
    );
    assert.equal(registrationAttempted, false);
    await assert.rejects(
      () => registerHyperbrowserOAuthClient("http://adrians-mind.vercel.app/callback", fetchMock),
      /must use HTTPS/i,
    );
  });

  it("creates only the owner's hosted web-tool MCP endpoint record", () => {
    const grant = {
      ownerId: "owner-a",
      connector: "hyperbrowser" as const,
      accessTokenEnc: "ciphertext",
      clientId: "public-client-id",
      grantGeneration: "grant-123",
      connectedAt: new Date(0).toISOString(),
    };
    const row = hyperbrowserMcpRecord(grant);
    assert.equal(row.id, HYPERBROWSER_REGISTRY_PREFIX + "grant-123");
    assert.equal(row.url, HYPERBROWSER_MCP_URL);
    assert.equal(row.protocol, "mcp");
    assert.equal(row.enabled, true);
    assert.equal(row.token, undefined);
    assert.equal(row.tokenEnc, undefined);
  });
});

describe("Hyperbrowser automatic agent tool policy", () => {
  it("allows only the four read-oriented web tools, never browser task execution", () => {
    assert.equal(isHyperbrowserSafeAgentTool("search_web"), true);
    assert.equal(isHyperbrowserSafeAgentTool("web_fetch"), true);
    assert.equal(isHyperbrowserSafeAgentTool("crawl_website"), true);
    assert.equal(isHyperbrowserSafeAgentTool("extract_json_from_webpage"), true);
    assert.equal(isHyperbrowserSafeAgentTool("run_browser_task"), false);
    assert.equal(isHyperbrowserSafeAgentTool("create_browser_session"), false);
  });

  it("allows bounded browser tasks only through the separately confirmed path", () => {
    assert.equal(safeHyperbrowserAgentArguments("run_browser_task", { task: "Visit a public page" }).ok, false);
    assert.deepEqual(safeHyperbrowserApprovedTaskArguments("run_browser_task", {
      task: "Visit a public page",
      startUrl: "https://example.com",
    }), {
      ok: true,
      args: {
        task: "Visit a public page",
        startUrl: "https://example.com",
        maxSteps: 10,
        maxFailures: 3,
        returnScreenshot: true,
        includeSteps: true,
      },
    });
    assert.equal(safeHyperbrowserApprovedTaskArguments("run_browser_task", {
      task: "Visit a public page",
      startUrl: "http://127.0.0.1/private",
    }).ok, false);
    assert.equal(safeHyperbrowserApprovedTaskArguments("run_browser_task", {
      task: "Visit a public page",
      maxSteps: 16,
    }).ok, false);
    assert.equal(safeHyperbrowserApprovedTaskArguments("run_browser_task", {
      task: "Visit a public page",
      shell: "whoami",
    }).ok, false);
  });

  it("removes interactive actions and complex JSON Schema from tool input contracts", () => {
    const webFetch = hyperbrowserAgentInputSchema("web_fetch", {
      type: "object",
      properties: { url: { type: "string" }, actions: { type: "object" } },
      required: ["url"],
    }) as { properties: Record<string, unknown> };
    assert.equal(Object.hasOwn(webFetch.properties, "actions"), false);

    const extract = hyperbrowserAgentInputSchema("extract_json_from_webpage", {
      type: "object",
      properties: {
        urls: { oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
        prompt: { type: "string" },
        schema: { type: "object", additionalProperties: true },
        maxUrls: { type: "integer", minimum: 1, maximum: 25 },
      },
      required: ["urls", "prompt"],
    }) as { properties: Record<string, { type?: string }>; required: string[] };
    assert.equal(extract.properties.urls.type, "string");
    assert.equal(Object.hasOwn(extract.properties, "schema"), false);
    assert.equal(extract.required.includes("schema"), false);
  });

  it("rejects interactive inputs and enforces bounded website research", () => {
    assert.equal(safeHyperbrowserAgentArguments("web_fetch", {
      url: "https://example.com",
      actions: { steps: [{ type: "click" }] },
    }).ok, false);
    assert.equal(safeHyperbrowserAgentArguments("run_browser_task", { task: "Submit a form" }).ok, false);
    assert.equal(safeHyperbrowserAgentArguments("crawl_website", {
      url: "https://example.com", maxPages: 11,
    }).ok, false);
    assert.equal(safeHyperbrowserAgentArguments("crawl_website", {
      url: "https://example.com", maxDepth: 4,
    }).ok, false);
    assert.equal(safeHyperbrowserAgentArguments("extract_json_from_webpage", {
      urls: "https://example.com", prompt: "Extract title", maxUrls: 11,
    }).ok, false);
    assert.equal(safeHyperbrowserAgentArguments("search_web", {
      query: "free public documentation",
    }).ok, true);
    assert.deepEqual(safeHyperbrowserAgentArguments("crawl_website", {
      url: "https://example.com",
    }), { ok: true, args: { url: "https://example.com", maxPages: 10, maxDepth: 3 } });
    assert.deepEqual(safeHyperbrowserAgentArguments("extract_json_from_webpage", {
      urls: "https://example.com", prompt: "Extract the title",
    }), { ok: true, args: { urls: "https://example.com", prompt: "Extract the title", maxUrls: 1 } });
    assert.equal(safeHyperbrowserAgentArguments("web_fetch", { url: "http://example.com" }).ok, false);
    assert.equal(safeHyperbrowserAgentArguments("web_fetch", { url: "https://localhost" }).ok, false);
    assert.equal(safeHyperbrowserAgentArguments("web_fetch", { url: "https://192.168.1.10" }).ok, false);
    assert.equal(safeHyperbrowserAgentArguments("web_fetch", { url: "https://router.localhost" }).ok, false);
    assert.equal(safeHyperbrowserAgentArguments("web_fetch", { url: "https://fake.test" }).ok, false);
  });
});

describe("Hyperbrowser dynamic client registration circuit breaker", () => {
  it("refuses while open without calling Hyperbrowser, counts 5xx only, and closes on registration", async () => {
    let clock = 7_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    const redirect = "https://adrians-mind.vercel.app/api/mind/oauth/hyperbrowser/callback";
    const metadata = {
      issuer: HYPERBROWSER_OAUTH_ISSUER,
      authorization_endpoint: "https://app.hyperbrowser.ai/oauth/authorize",
      token_endpoint: "https://app.hyperbrowser.ai/oauth/token",
      registration_endpoint: "https://app.hyperbrowser.ai/oauth/reg",
    };
    const scope = { calls: 0 };
    const mock = (metadataStatus: number, registrationStatus: number) => (async (input: URL | RequestInfo) => {
      scope.calls += 1;
      const url = String(input);
      if (url.endsWith("/.well-known/oauth-authorization-server")) return response(metadataStatus === 200 ? metadata : {}, metadataStatus);
      return response(registrationStatus === 201 ? { client_id: "registered-public-client", token_endpoint_auth_method: "none" } : {}, registrationStatus);
    }) as typeof fetch;
    // A rejected registration body (400) is not an upstream failure.
    await assert.rejects(() => registerHyperbrowserOAuthClient(redirect, mock(200, 400), circuits), /did not register a public OAuth client/i);
    assert.equal(circuits.snapshot(hyperbrowserRegistrationCircuitKey)?.consecutiveFailures ?? 0, 0);
    await assert.rejects(() => registerHyperbrowserOAuthClient(redirect, mock(503, 201), circuits), /metadata is unavailable/i);
    await assert.rejects(() => registerHyperbrowserOAuthClient(redirect, mock(200, 503), circuits), /did not register a public OAuth client/i);
    assert.equal(circuits.snapshot(hyperbrowserRegistrationCircuitKey)?.state, "open");
    const before = scope.calls;
    await assert.rejects(() => registerHyperbrowserOAuthClient(redirect, mock(200, 201), circuits), /paused after repeated upstream failures/i);
    assert.equal(scope.calls, before, "no Hyperbrowser request while the breaker is open");
    clock += 6_000;
    assert.equal(await registerHyperbrowserOAuthClient(redirect, mock(200, 201), circuits), "registered-public-client");
    assert.equal(circuits.snapshot(hyperbrowserRegistrationCircuitKey)?.state, "closed");
  });
});

describe("Hyperbrowser registration breaker resolves half-open trials on non-outage answers", () => {
  it("closes on a 400 registration refusal and a 2xx mismatched metadata document", async () => {
    const redirect = "https://adrians-mind.vercel.app/api/mind/oauth/hyperbrowser/callback";
    const goodMetadata = {
      issuer: HYPERBROWSER_OAUTH_ISSUER,
      authorization_endpoint: "https://app.hyperbrowser.ai/oauth/authorize",
      token_endpoint: "https://app.hyperbrowser.ai/oauth/token",
      registration_endpoint: "https://app.hyperbrowser.ai/oauth/reg",
    };
    let clock = 8_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const outage = (async (input: URL | RequestInfo) =>
      String(input).endsWith("/.well-known/oauth-authorization-server")
        ? response(goodMetadata, 200)
        : response({}, 503)) as typeof fetch;
    await assert.rejects(() => registerHyperbrowserOAuthClient(redirect, outage, circuits), /did not register a public OAuth client/i);
    assert.equal(circuits.snapshot(hyperbrowserRegistrationCircuitKey)?.state, "open");
    clock += 6_000;
    const refused = (async (input: URL | RequestInfo) =>
      String(input).endsWith("/.well-known/oauth-authorization-server")
        ? response(goodMetadata, 200)
        : response({}, 400)) as typeof fetch;
    await assert.rejects(() => registerHyperbrowserOAuthClient(redirect, refused, circuits), /did not register a public OAuth client/i);
    assert.equal(circuits.snapshot(hyperbrowserRegistrationCircuitKey)?.state, "closed", "a 400 refusal is an answer, not an outage");
    await assert.rejects(() => registerHyperbrowserOAuthClient(redirect, outage, circuits), /did not register a public OAuth client/i);
    assert.equal(circuits.snapshot(hyperbrowserRegistrationCircuitKey)?.state, "open");
    clock += 6_000;
    const mismatched = (async () => response({ ...goodMetadata, issuer: "https://evil.example" }, 200)) as typeof fetch;
    await assert.rejects(() => registerHyperbrowserOAuthClient(redirect, mismatched, circuits), /did not match its trusted issuer/i);
    assert.equal(circuits.snapshot(hyperbrowserRegistrationCircuitKey)?.state, "closed", "a mismatched 2xx metadata document is not an outage");
  });
});

describe("hyperbrowser registration breaker ignores caller aborts but counts timeouts", () => {
  it("does not record a failure for a caller AbortError and does for a TimeoutError", async () => {
    const { isCallerAbort, registerHyperbrowserOAuthClient } = await import("./hyperbrowser-mcp.ts");
    const { CircuitRegistry } = await import("../integration-resilience.ts");
    assert.equal(isCallerAbort(Object.assign(new Error("caller stopped"), { name: "AbortError" })), true);
    assert.equal(isCallerAbort(Object.assign(new Error("timed out"), { name: "TimeoutError" })), false);

    const now = 1_000_000;
    const aborted = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
    await assert.rejects(() => registerHyperbrowserOAuthClient(
      "https://example.test/callback",
      (async () => { throw Object.assign(new Error("caller stopped"), { name: "AbortError" }); }) as typeof fetch,
      aborted,
    ));
    assert.equal(aborted.openKeys(now).length, 0, "a caller abort must not open the registration breaker");

    const timedOut = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
    await assert.rejects(() => registerHyperbrowserOAuthClient(
      "https://example.test/callback",
      (async () => { throw Object.assign(new Error("timed out"), { name: "TimeoutError" }); }) as typeof fetch,
      timedOut,
    ));
    assert.equal(timedOut.openKeys(now).length, 1, "a real timeout still counts toward the registration breaker");
  });
});

it("releases a half-open hyperbrowser registration trial when the caller aborts", async () => {
  const { registerHyperbrowserOAuthClient } = await import("./hyperbrowser-mcp.ts");
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  let now = 2_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "oauth-register:hyperbrowser";
  await assert.rejects(() => registerHyperbrowserOAuthClient(
    "https://example.test/callback",
    (async () => new Response("{}", { status: 503 })) as typeof fetch,
    circuits,
  ));
  assert.equal(circuits.snapshot(key)?.state, "open");
  now += 5_000;
  await assert.rejects(() => registerHyperbrowserOAuthClient(
    "https://example.test/callback",
    (async () => { throw Object.assign(new Error("caller stopped"), { name: "AbortError" }); }) as typeof fetch,
    circuits,
  ));
  assert.equal(circuits.snapshot(key)?.state, "closed", "a caller abort is not an upstream outage");
});

it("records an outage when the 2xx registration body read is aborted by our deadline", async () => {
  const { registerHyperbrowserOAuthClient } = await import("./hyperbrowser-mcp.ts");
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  const redirect = "https://adrians-mind.vercel.app/api/mind/oauth/hyperbrowser/callback";
  const goodMetadata = {
    issuer: HYPERBROWSER_OAUTH_ISSUER,
    authorization_endpoint: "https://app.hyperbrowser.ai/oauth/authorize",
    token_endpoint: "https://app.hyperbrowser.ai/oauth/token",
    registration_endpoint: "https://app.hyperbrowser.ai/oauth/reg",
  };
  let now = 3_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
  const key = hyperbrowserRegistrationCircuitKey;
  const outage = (async (input: URL | RequestInfo) =>
    String(input).endsWith("/.well-known/oauth-authorization-server")
      ? response(goodMetadata, 200)
      : response({}, 503)) as typeof fetch;
  await assert.rejects(() => registerHyperbrowserOAuthClient(redirect, outage, circuits));
  assert.equal(circuits.snapshot(key)?.state, "open");
  now += 5_000;
  const timedOut = (async (input: URL | RequestInfo) => {
    if (String(input).endsWith("/.well-known/oauth-authorization-server")) return response(goodMetadata, 200);
    return {
      ok: true, status: 200, headers: new Headers(),
      json: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
    };
  }) as unknown as typeof fetch;
  await assert.rejects(() => registerHyperbrowserOAuthClient(redirect, timedOut, circuits));
  assert.equal(circuits.snapshot(key)?.state, "open", "a registration body-read timeout must stay an outage");
});

it("preserves timeout abort reasons for both Hyperbrowser OAuth metadata and registration bodies", async () => {
  const redirect = "https://adrians-mind.vercel.app/api/mind/oauth/hyperbrowser/callback";
  const goodMetadata = {
    issuer: HYPERBROWSER_OAUTH_ISSUER,
    authorization_endpoint: "https://app.hyperbrowser.ai/oauth/authorize",
    token_endpoint: "https://app.hyperbrowser.ai/oauth/token",
    registration_endpoint: "https://app.hyperbrowser.ai/oauth/reg",
  };
  let now = 4_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
  const key = hyperbrowserRegistrationCircuitKey;
  await assert.rejects(() => registerHyperbrowserOAuthClient(redirect, (async () => response({}, 503)) as typeof fetch, circuits));
  assert.equal(circuits.snapshot(key)?.state, "open");
  now += 5_000;
  const metadataAbort = new AbortController();
  const metadataReader = (async () => ({
    ok: true, status: 200, headers: new Headers(),
    json: async () => {
      metadataAbort.abort(new DOMException("The operation timed out", "TimeoutError"));
      throw new TypeError("The operation was aborted");
    },
  })) as unknown as typeof fetch;
  await assert.rejects(() => registerHyperbrowserOAuthClient(redirect, metadataReader, circuits, metadataAbort.signal));
  assert.equal(circuits.snapshot(key)?.state, "open", "normalized metadata-body abort must reopen the trial");

  now += 5_000;
  const registrationAbort = new AbortController();
  const registrationReader = (async (input: URL | RequestInfo) => {
    if (String(input).endsWith("/.well-known/oauth-authorization-server")) return response(goodMetadata);
    return {
      ok: true, status: 200, headers: new Headers(),
      json: async () => {
        registrationAbort.abort(new DOMException("The operation timed out", "TimeoutError"));
        throw new TypeError("The operation was aborted");
      },
    };
  }) as unknown as typeof fetch;
  await assert.rejects(() => registerHyperbrowserOAuthClient(redirect, registrationReader, circuits, registrationAbort.signal));
  assert.equal(circuits.snapshot(key)?.state, "open", "normalized registration-body abort must reopen the trial");
});
