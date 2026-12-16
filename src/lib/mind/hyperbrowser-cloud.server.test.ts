import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import type { Sql } from "../db.ts";
import { createHyperbrowserCloudWorker, readOwnerHyperbrowserApiKey, removeOwnerHyperbrowserApiKey, saveOwnerHyperbrowserApiKey } from "./hyperbrowser-cloud.server.ts";
import { encryptSecret } from "./connectors/crypto.ts";
import type { Browser, BrowserContext, Page } from "playwright-core";

function sqlAdapter(db: PGlite | Transaction): Sql {
  const sql = (() => { throw new Error("Use the query interface"); }) as unknown as Sql;
  sql.query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
  if (db instanceof PGlite) sql.transaction = fn => db.transaction(tx => fn(sqlAdapter(tx)));
  return sql;
}

async function setup(t: { after: (fn: () => unknown) => void }) {
  const db = await PGlite.create();
  t.after(() => db.close());
  for (const name of ["0001_auth.sql", "0002_mind.sql", "0007_oauth_connections.sql", "0028_managed_browser.sql", "0029_managed_browser_controls.sql", "0040_hyperbrowser_cloud_browser.sql"]) {
    await db.exec(await readFile(new URL("../../../migrations/" + name, import.meta.url), "utf8"));
  }
  return sqlAdapter(db);
}

test("Hyperbrowser API key is encrypted, owner-scoped and cannot be removed while a browser is active", async t => {
  const previous = process.env.CONNECTOR_TOKEN_SECRET;
  process.env.CONNECTOR_TOKEN_SECRET = "mind-os-test-secret-with-sufficient-length";
  t.after(() => { if (previous === undefined) delete process.env.CONNECTOR_TOKEN_SECRET; else process.env.CONNECTOR_TOKEN_SECRET = previous; });
  const sql = await setup(t);
  const saved = await saveOwnerHyperbrowserApiKey("owner-a", "hb_test_key_0123456789abcdef", { sql });
  assert.deepEqual(saved, { ok: true });
  assert.equal(await readOwnerHyperbrowserApiKey("owner-a", { sql }), "hb_test_key_0123456789abcdef");
  assert.equal(await readOwnerHyperbrowserApiKey("owner-b", { sql }), null);
  const rows = await sql.query<{ api_key_enc: string }>(
    "select api_key_enc from mind_hyperbrowser_credentials where user_id=$1",
    ["owner-a"],
  );
  assert.ok(rows[0].api_key_enc);
  assert.notEqual(rows[0].api_key_enc, "hb_test_key_0123456789abcdef");

  const id = "d7a2e3f8-12b2-4c2d-9d2a-3c5f7a9b1c2d";
  await sql.query(
    "insert into mind_managed_browser_control(user_id,session_id,origin,phase,expires_at) values($1,$2,$3,'managed',now()+interval '5 minutes')",
    ["owner-a", id, "https://example.com"],
  );
  const rotated = await saveOwnerHyperbrowserApiKey("owner-a", "hb_replacement_key_0123456789abcdef", { sql });
  assert.equal(rotated.ok, false, "active browser sessions keep the API key needed to stop them");
  assert.equal(await readOwnerHyperbrowserApiKey("owner-a", { sql }), "hb_test_key_0123456789abcdef");
  assert.deepEqual(await saveOwnerHyperbrowserApiKey("owner-a", "hb_test_key_0123456789abcdef", { sql }), { ok: true });
  const denied = await removeOwnerHyperbrowserApiKey("owner-a", { sql });
  assert.equal(denied.ok, false);
  await sql.query("update mind_managed_browser_control set phase='closed' where user_id=$1 and session_id=$2", ["owner-a", id]);
  assert.deepEqual(await removeOwnerHyperbrowserApiKey("owner-a", { sql }), { ok: true });
  assert.equal(await readOwnerHyperbrowserApiKey("owner-a", { sql }), null);
});

test("hosted cloud session starts without a worker URL, blocks external top-level navigation and stops cleanly", async t => {
  const previous = process.env.CONNECTOR_TOKEN_SECRET;
  process.env.CONNECTOR_TOKEN_SECRET = "mind-os-test-secret-with-sufficient-length";
  t.after(() => { if (previous === undefined) delete process.env.CONNECTOR_TOKEN_SECRET; else process.env.CONNECTOR_TOKEN_SECRET = previous; });
  const sql = await setup(t);
  await sql.query("insert into mind_snapshot(user_id,payload) values($1,'{}'::jsonb)", ["owner-cloud"]);
  const apiCalls: { method: string; url: string; headers: Record<string, string>; body?: unknown }[] = [];
  const liveUrl = "https://app.hyperbrowser.ai/live?token=owner-session-token";
  const wsEndpoint = "wss://connect.hyperbrowser.ai/?sessionId=provider-session-01";
  const request = async (method: string, url: URL, headers: Record<string, string>, body?: unknown) => {
    apiCalls.push({ method, url: url.toString(), headers, body });
    if (method === "POST" && url.pathname === "/api/session") {
      return { status: 200, ok: true, data: { id: "provider-session-01", status: "active", wsEndpoint, liveUrl } };
    }
    if (method === "PUT" && url.pathname.endsWith("/stop")) return { status: 200, ok: true, data: {} };
    if (method === "GET" && url.pathname === "/api/session/provider-session-01") {
      return { status: 200, ok: true, data: { status: "active", liveUrl } };
    }
    return { status: 404, ok: false, data: {} };
  };

  let routeHandler: ((route: unknown) => Promise<void>) | undefined;
  let pageUrl = "about:blank";
  let externalAbort = false;
  let unrouteCalls = 0;
  const frameBytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const page = {
    setDefaultTimeout: () => undefined,
    url: () => pageUrl,
    goto: async (url: string) => { pageUrl = url; },
    screenshot: async () => frameBytes,
    waitForLoadState: async () => undefined,
    mouse: {
      click: async () => {
        assert.ok(routeHandler, "origin guard must be installed before clicks");
        let aborted = false;
        await routeHandler({
          request: () => ({
            isNavigationRequest: () => true,
            frame: () => ({ parentFrame: () => null }),
            url: () => "https://unapproved.example/out",
          }),
          abort: async () => { aborted = true; },
          continue: async () => undefined,
        });
        externalAbort = aborted;
      },
      wheel: async () => undefined,
    },
  } as unknown as Page;
  const context = {
    pages: () => [page],
    newPage: async () => page,
    route: async (_pattern: string, handler: (route: unknown) => Promise<void>) => { routeHandler = handler; },
    unroute: async () => { unrouteCalls += 1; },
  } as unknown as BrowserContext;
  const browser = {
    contexts: () => [context],
    newContext: async () => context,
    close: async () => undefined,
  } as unknown as Browser;

  const worker = createHyperbrowserCloudWorker({
    sql, owner: "owner-cloud", apiKey: "hb_test_key_0123456789abcdef",
    dependencies: { request, connect: async endpoint => { assert.equal(endpoint, wsEndpoint); return browser; } },
  });
  const workerId = "11111111-2222-4333-8444-555555555555";
  const start = await worker(workerId, { action: "start" }, "https://example.com", Date.now() + 900_000, "starting", "https://example.com");
  assert.equal(start.phase, "managed");
  assert.ok(start.frame?.image.startsWith("/9j/"));
  assert.equal(apiCalls[0].method, "POST");
  assert.equal((apiCalls[0].body as { timeoutMinutes: number }).timeoutMinutes, 15);
  assert.equal((apiCalls[0].body as { useProxy: boolean }).useProxy, false);
  const networkPolicy = apiCalls[0].body as { allowInternetAccess: boolean; denyOut: string[] };
  assert.equal(networkPolicy.allowInternetAccess, true);
  for (const range of [
    "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8",
    "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24",
    "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24",
    "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4", "255.255.255.255/32",
  ]) assert.ok(networkPolicy.denyOut.includes(range), `missing private/reserved egress block: ${range}`);
  assert.equal((apiCalls[0].body as { useStealth: boolean }).useStealth, false);
  assert.equal(apiCalls[0].headers["x-api-key"], "hb_test_key_0123456789abcdef");

  const follow = await worker(workerId, { action: "follow", x: 30, y: 40 }, undefined, undefined, "managed", "https://example.com");
  assert.equal(follow.phase, "managed");
  assert.equal(follow.refusedLink, true);
  assert.equal(externalAbort, true);

  assert.ok(routeHandler, "request egress guard must be installed");
  const routeAttempt = async (url: string, navigation = false, subframe = false) => {
    let aborted = false;
    let continued = false;
    await routeHandler?.({
      request: () => ({
        isNavigationRequest: () => navigation,
        frame: () => ({ parentFrame: () => subframe ? ({}) : null }),
        url: () => url,
      }),
      abort: async () => { aborted = true; },
      continue: async () => { continued = true; },
    });
    return { aborted, continued };
  };
  assert.equal((await routeAttempt("http://[::1]/admin")).aborted, true, "IPv6 loopback subresources are blocked");
  assert.equal((await routeAttempt("http://169.254.169.254/latest/meta-data")).aborted, true, "metadata IP requests are blocked");
  assert.equal((await routeAttempt("http://metadata.google.internal/latest/meta-data", true, true)).aborted, true, "private iframe navigation is blocked");
  assert.equal((await routeAttempt("https://cdn.example/assets/image.png")).continued, true, "public image requests remain allowed");

  const takeover = await worker(workerId, { action: "takeover" }, undefined, undefined, "managed", "https://example.com");
  assert.equal(takeover.phase, "manual");
  assert.equal(takeover.liveUrl, liveUrl);

  const closed = await worker(workerId, { action: "stop" }, undefined, undefined, "manual", "https://example.com");
  assert.equal(closed.phase, "closed");
  const stored = await sql.query<{ provider_session_id: string }>(
    "select provider_session_id from mind_hyperbrowser_cloud_sessions where user_id=$1 and worker_session_id=$2",
    ["owner-cloud", workerId],
  );
  assert.equal(stored.length, 0);
  assert.ok(apiCalls.some(call => call.method === "PUT" && call.url.endsWith("/api/session/provider-session-01/stop")));
  assert.ok(unrouteCalls >= 1, "temporary navigation guard is removed after each browser action");
});

test("manual takeover rejects an invalid saved live URL while recovery can refresh it", async t => {
  const previous = process.env.CONNECTOR_TOKEN_SECRET;
  process.env.CONNECTOR_TOKEN_SECRET = "mind-os-test-secret-with-sufficient-length";
  t.after(() => { if (previous === undefined) delete process.env.CONNECTOR_TOKEN_SECRET; else process.env.CONNECTOR_TOKEN_SECRET = previous; });
  const sql = await setup(t);
  await sql.query("insert into mind_snapshot(user_id,payload) values($1,'{}'::jsonb)", ["owner-live-url"]);
  const apiCalls: string[] = [];
  const liveUrl = "https://app.hyperbrowser.ai/live?token=refreshed-owner-session";
  const wsEndpoint = "wss://connect.hyperbrowser.ai/?sessionId=provider-session-live-url";
  const request = async (method: string, url: URL) => {
    apiCalls.push(method + " " + url.pathname);
    if (method === "POST" && url.pathname === "/api/session") {
      return { status: 200, ok: true, data: { id: "provider-session-live-url", status: "active", wsEndpoint, liveUrl } };
    }
    if (method === "GET" && url.pathname === "/api/session/provider-session-live-url") {
      return { status: 200, ok: true, data: { status: "active", liveUrl } };
    }
    if (method === "PUT" && url.pathname.endsWith("/stop")) return { status: 200, ok: true, data: {} };
    return { status: 404, ok: false, data: {} };
  };
  const page = {
    setDefaultTimeout: () => undefined, url: () => "https://example.com/",
    goto: async () => undefined, screenshot: async () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
    waitForLoadState: async () => undefined,
  } as unknown as Page;
  const context = {
    pages: () => [page], newPage: async () => page,
    route: async () => undefined, unroute: async () => undefined,
  } as unknown as BrowserContext;
  const browser = { contexts: () => [context], newContext: async () => context, close: async () => undefined } as unknown as Browser;
  const worker = createHyperbrowserCloudWorker({
    sql, owner: "owner-live-url", apiKey: "hb_test_key_0123456789abcdef",
    dependencies: { request, connect: async () => browser },
  });
  const id = "44444444-5555-4666-8777-888888888888";
  const started = await worker(id, { action: "start" }, "https://example.com", undefined, "starting", "https://example.com");
  assert.equal(started.phase, "managed");

  const invalidCiphertext = encryptSecret("https://evil.example/live?token=not-owner-controlled").ciphertext;
  await sql.query(
    "update mind_hyperbrowser_cloud_sessions set live_url_enc=$3 where user_id=$1 and worker_session_id=$2",
    ["owner-live-url", id, invalidCiphertext],
  );
  await assert.rejects(
    () => worker(id, { action: "takeover" }, undefined, undefined, "managed", "https://example.com"),
    /live-view URL is invalid/,
  );

  const recovered = await worker(id, { action: "recover" }, undefined, undefined, "managed", "https://example.com");
  assert.equal(recovered.phase, "managed");
  assert.ok(apiCalls.includes("GET /api/session/provider-session-live-url"));
});

test("stop confirms provider shutdown when saved browser endpoints cannot be decrypted", async t => {
  const previous = process.env.CONNECTOR_TOKEN_SECRET;
  process.env.CONNECTOR_TOKEN_SECRET = "mind-os-test-secret-with-sufficient-length";
  t.after(() => { if (previous === undefined) delete process.env.CONNECTOR_TOKEN_SECRET; else process.env.CONNECTOR_TOKEN_SECRET = previous; });
  const sql = await setup(t);
  await sql.query("insert into mind_snapshot(user_id,payload) values($1,'{}'::jsonb)", ["owner-corrupt"]);
  const apiCalls: string[] = [];
  const wsEndpoint = "wss://connect.hyperbrowser.ai/?sessionId=provider-session-corrupt";
  const liveUrl = "https://app.hyperbrowser.ai/live?token=provider-session-token";
  const request = async (method: string, url: URL) => {
    apiCalls.push(method + " " + url.pathname);
    if (method === "POST" && url.pathname === "/api/session") {
      return { status: 200, ok: true, data: { id: "provider-session-corrupt", status: "active", wsEndpoint, liveUrl } };
    }
    if (method === "PUT" && url.pathname.endsWith("/stop")) return { status: 200, ok: true, data: {} };
    return { status: 404, ok: false, data: {} };
  };
  const page = {
    setDefaultTimeout: () => undefined,
    url: () => "https://example.com/",
    goto: async () => undefined,
    screenshot: async () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
  } as unknown as Page;
  const context = { pages: () => [page], route: async () => undefined } as unknown as BrowserContext;
  const browser = { contexts: () => [context], close: async () => undefined } as unknown as Browser;
  const worker = createHyperbrowserCloudWorker({
    sql, owner: "owner-corrupt", apiKey: "hb_test_key_0123456789abcdef",
    dependencies: { request, connect: async () => browser },
  });
  const id = "33333333-4444-4555-8666-777777777777";
  const started = await worker(id, { action: "start" }, "https://example.com", undefined, "starting", "https://example.com");
  assert.equal(started.phase, "managed");
  assert.ok(apiCalls.includes("POST /api/session"));

  // Corrupt only the persisted browser endpoint ciphertext while preserving the owner's API key.
  await sql.query(
    "update mind_hyperbrowser_cloud_sessions set ws_endpoint_enc=$3 where user_id=$1 and worker_session_id=$2",
    ["owner-corrupt", id, "corrupted-endpoint-ciphertext"],
  );
  const stopped = await worker(id, { action: "stop" }, undefined, undefined, "uncertain");
  assert.equal(stopped.phase, "closed");
  assert.ok(apiCalls.includes("PUT /api/session/provider-session-corrupt/stop"));
  const remaining = await sql.query<{ worker_session_id: string }>(
    "select worker_session_id from mind_hyperbrowser_cloud_sessions where user_id=$1 and worker_session_id=$2",
    ["owner-corrupt", id],
  );
  assert.equal(remaining.length, 0);
});

test("cloud session secrets are not stored in the browser control receipts", async t => {
  const previous = process.env.CONNECTOR_TOKEN_SECRET;
  process.env.CONNECTOR_TOKEN_SECRET = "mind-os-test-secret-with-sufficient-length";
  t.after(() => { if (previous === undefined) delete process.env.CONNECTOR_TOKEN_SECRET; else process.env.CONNECTOR_TOKEN_SECRET = previous; });
  const sql = await setup(t);
  await sql.query("insert into mind_snapshot(user_id,payload) values($1,'{}'::jsonb)", ["owner-secrets"]);
  const wsEndpoint = "wss://connect.hyperbrowser.ai?sessionId=provider-session-02";
  const liveUrl = "https://app.hyperbrowser.ai/live?token=do-not-return-session-token";
  const request = async () => ({ status: 200, ok: true, data: { id: "provider-session-02", status: "active", wsEndpoint, liveUrl } });
  const page = {
    setDefaultTimeout: () => undefined, url: () => "https://example.com/",
    goto: async () => undefined, screenshot: async () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
  } as unknown as Page;
  const context = { pages: () => [page], route: async () => undefined } as unknown as BrowserContext;
  const browser = { contexts: () => [context], close: async () => undefined } as unknown as Browser;
  const worker = createHyperbrowserCloudWorker({ sql, owner: "owner-secrets", apiKey: "hb_test_key_0123456789abcdef",
    dependencies: { request, connect: async () => browser } });
  const id = "22222222-3333-4444-8555-666666666666";
  await worker(id, { action: "start" }, "https://example.com", undefined, "starting", "https://example.com");
  const rows = await sql.query<{ ws_endpoint_enc: string; live_url_enc: string }>(
    "select ws_endpoint_enc,live_url_enc from mind_hyperbrowser_cloud_sessions where user_id=$1 and worker_session_id=$2",
    ["owner-secrets", id],
  );
  assert.equal(rows.length, 1);
  assert.ok(!rows[0].ws_endpoint_enc.includes("connect.hyperbrowser.ai"));
  assert.ok(!rows[0].live_url_enc.includes("do-not-return-session-token"));
});

test("Hyperbrowser body-read timeout propagates unmarked for managed-browser breaker failure", async () => {
  const source = await readFile(new URL("./hyperbrowser-cloud.server.ts", import.meta.url), "utf8");
  assert.match(source, /catch \(caught\) \{\s*\/\/ A deadline timeout remains a transport outage[\s\S]*?if \(caught instanceof Error && caught.name === "TimeoutError"\) throw caught;/,
    "the pinned Hyperbrowser body reader must not wrap its deadline as answered malformed data");
});
