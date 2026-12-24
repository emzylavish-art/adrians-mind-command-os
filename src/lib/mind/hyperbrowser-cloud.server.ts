import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import type { Sql } from "../db.ts";
import { connectorTokenSecretStatus, decryptSecret, encryptSecret } from "./connectors/crypto.ts";
import { isLocalHostname, isPrivateAddressLiteral, resolveAndPinMcpHostname, pinnedHttpFetch } from "./mcp/http-dns-pin.ts";
import { readCappedBody } from "./mcp/http-body.ts";
import { managedBrowserHeight, managedBrowserWidth, type BrowserInput, type BrowserPhase, type ManagedFrame } from "./managed-browser.ts";

const HYPERBROWSER_API = "https://api.hyperbrowser.ai";
const SCREEN = { width: managedBrowserWidth, height: managedBrowserHeight };
const SESSION_TIMEOUT_MINUTES = 15;
const MAX_JSON_BYTES = 1_000_000;
// Hyperbrowser's session-level denyOut policy applies to every browser egress
// request, including subframes and fetch/XHR/image requests that Playwright's
// main-frame navigation guard cannot see. Keep public internet access, but
// deny non-public/reserved IPv4 ranges at the provider network boundary.
const HYPERBROWSER_DENY_OUT = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  "240.0.0.0/4",
  "255.255.255.255/32",
] as const;

type SecretRow = { api_key_enc: string };
type CloudSessionRow = { provider_session_id: string; ws_endpoint_enc: string; live_url_enc: string };
type JsonReply = { status: number; ok: boolean; data: unknown; retryAfter?: string | null };
type JsonRequest = (method: string, url: URL, headers: Record<string, string>, body?: unknown) => Promise<JsonReply>;
type ConnectBrowser = (endpoint: string) => Promise<Browser>;

export type HyperbrowserKeyDependencies = { sql?: Sql; secret?: string };
export type HyperbrowserKeySaveResult = { ok: true } | { ok: false; error: string };

function validHyperbrowserApiKey(value: unknown): value is string {
  return typeof value === "string" && value.trim().length >= 16 && value.trim().length <= 1024 &&
    !/[\p{Cc} ]/u.test(value);
}

async function credentialSql(deps: HyperbrowserKeyDependencies): Promise<Sql> {
  return deps.sql ?? (await import("../db.ts")).getSql();
}

/** Reads only the API key saved by this authenticated owner; no cross-account fallback exists. */
export async function readOwnerHyperbrowserApiKey(owner: string, deps: HyperbrowserKeyDependencies = {}): Promise<string | null> {
  if (!owner) return null;
  try {
    const rows = await (await credentialSql(deps)).query<SecretRow>(
      "select api_key_enc from mind_hyperbrowser_credentials where user_id=$1",
      [owner],
    );
    const key = rows[0]?.api_key_enc ? decryptSecret(rows[0].api_key_enc, deps.secret) : null;
    return key && validHyperbrowserApiKey(key) ? key : null;
  } catch {
    return null;
  }
}

/** Persists an owner key transactionally; active sessions cannot lose their stop credential. */
export async function saveOwnerHyperbrowserApiKey(
  owner: string, value: string, deps: HyperbrowserKeyDependencies = {},
): Promise<HyperbrowserKeySaveResult> {
  const key = value.trim();
  if (!owner) return { ok: false, error: "Sign in is required. Nothing was saved." };
  if (!validHyperbrowserApiKey(key)) return { ok: false, error: "Enter a valid Hyperbrowser API key. Nothing was saved." };
  const secret = connectorTokenSecretStatus(deps.secret);
  if (!secret.ok) return { ok: false, error: "Credential encryption is not configured. Nothing was saved." };
  try {
    const sql = await credentialSql(deps);
    if (!sql.transaction) return { ok: false, error: "Hyperbrowser keys require transactional storage. Nothing was saved." };
    return await sql.transaction(async tx => {
      await tx.query("insert into mind_snapshot(user_id,payload) values($1,'{}'::jsonb) on conflict do nothing", [owner]);
      // Match the browser-start/disconnect lock order to prevent key rotation
      // from racing a session claim or removing the credential needed to stop it.
      await tx.query("insert into mind_control(user_id,halted) values($1,false) on conflict do nothing", [owner]);
      await tx.query("select user_id from mind_control where user_id=$1 for update", [owner]);
      const [existing] = await tx.query<SecretRow>(
        "select api_key_enc from mind_hyperbrowser_credentials where user_id=$1 for update",
        [owner],
      );
      const existingKey = existing?.api_key_enc ? decryptSecret(existing.api_key_enc, secret.secret) : null;
      const active = await tx.query<{ session_id: string }>(
        "select session_id from mind_managed_browser_control where user_id=$1 and phase<>'closed' and expires_at>now() limit 1",
        [owner],
      );
      if (active.length) {
        return existingKey === key
          ? { ok: true }
          : { ok: false, error: "Close the active browser session before changing its Hyperbrowser key." };
      }
      const encrypted = encryptSecret(key, secret.secret).ciphertext;
      await tx.query(
        `insert into mind_hyperbrowser_credentials(user_id,api_key_enc,updated_at)
         values($1,$2,now())
         on conflict(user_id) do update set api_key_enc=excluded.api_key_enc,updated_at=excluded.updated_at`,
        [owner, encrypted],
      );
      return await readOwnerHyperbrowserApiKey(owner, { sql: tx, secret: secret.secret }) === key
        ? { ok: true }
        : { ok: false, error: "The encrypted key could not be confirmed after saving." };
    });
  } catch {
    return { ok: false, error: "The encrypted key could not be saved for this account." };
  }
}

/** Refuses to remove the API key while an owner still has an active cloud browser session. */
export async function removeOwnerHyperbrowserApiKey(
  owner: string, deps: HyperbrowserKeyDependencies = {},
): Promise<HyperbrowserKeySaveResult> {
  if (!owner) return { ok: false, error: "Sign in is required." };
  try {
    const sql = await credentialSql(deps);
    if (!sql.transaction) return { ok: false, error: "Hyperbrowser cannot be disconnected safely without transactional storage." };
    return await sql.transaction(async tx => {
      // Serialize disconnect with browser-start claims. The same account control
      // row is locked by managedBrowserRequest before it reserves a new session.
      await tx.query("insert into mind_control(user_id,halted) values($1,false) on conflict do nothing", [owner]);
      await tx.query("select user_id from mind_control where user_id=$1 for update", [owner]);
      const active = await tx.query<{ session_id: string }>(
        "select session_id from mind_managed_browser_control where user_id=$1 and phase<>'closed' and expires_at>now() limit 1",
        [owner],
      );
      if (active.length) return { ok: false, error: "Close the active browser session before disconnecting Hyperbrowser." };
      await tx.query("delete from mind_hyperbrowser_credentials where user_id=$1", [owner]);
      return { ok: true };
    });
  } catch {
    return { ok: false, error: "Hyperbrowser could not be disconnected safely." };
  }
}

function parseObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

async function defaultJsonRequest(method: string, url: URL, headers: Record<string, string>, body?: unknown): Promise<JsonReply> {
  const pinned = await resolveAndPinMcpHostname(url.hostname);
  if (!pinned.ok) throw new Error("Hyperbrowser API host could not be safely resolved.");
  const requestSignal = AbortSignal.timeout(12_000);
  const response = await pinnedHttpFetch(url, pinned.pinnedAddress, url.hostname, {
    method,
    headers: { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: requestSignal,
    streamResponse: "all",
  });
  let data: unknown = {};
  try {
    const capped = await readCappedBody(response, MAX_JSON_BYTES, { signal: requestSignal });
    if (!capped.ok) throw Object.assign(new Error("Hyperbrowser response exceeded the size limit."), { answered: true });
    if (capped.text) data = JSON.parse(capped.text) as unknown;
  } catch (caught) {
    // A deadline timeout remains a transport outage after the status line; only
    // other broken body reads are answered malformed replies.
    if (caught instanceof Error && caught.name === "TimeoutError") throw caught;
    if (caught instanceof Error && (caught as Error & { answered?: boolean }).answered) throw caught;
    throw Object.assign(new Error("Hyperbrowser returned an unreadable or invalid response."), { answered: true });
  }
  return { status: response.status, ok: response.ok, data,
    ...(response.ok ? {} : { retryAfter: response.status === 429 ? response.headers?.get?.("retry-after") ?? null : null }) };
}

function apiUrl(path: string): URL {
  const url = new URL(path, HYPERBROWSER_API);
  if (url.origin !== HYPERBROWSER_API) throw new Error("Invalid Hyperbrowser API destination.");
  return url;
}

function safeWsEndpoint(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "wss:" || url.hostname !== "connect.hyperbrowser.ai" ||
      url.username || url.password || url.hash || url.port) return null;
    return url.toString();
  } catch { return null; }
}

function safeLiveUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname !== "app.hyperbrowser.ai" ||
      url.pathname !== "/live" || url.username || url.password || url.hash || !url.searchParams.has("token")) return null;
    return url.toString();
  } catch { return null; }
}

function sessionId(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z0-9_-]{8,120}$/.test(value) ? value : null;
}

async function requestHyperbrowser(request: JsonRequest, method: string, path: string, apiKey: string, body?: unknown): Promise<JsonReply> {
  const reply = await request(method, apiUrl(path), { "x-api-key": apiKey }, body);
  if (!reply.ok) {
    const status = reply.status;
    throw Object.assign(new Error(status === 401 || status === 403
      ? "Hyperbrowser rejected this API key or its permissions."
      : status === 402 ? "Hyperbrowser requires available account credits before starting a browser session."
      : "Hyperbrowser could not complete the requested browser operation."), { status, retryAfterHeader: reply.retryAfter ?? null });
  }
  return reply;
}

async function readCloudSession(sql: Sql, owner: string, id: string): Promise<{
  providerId: string | null; wsEndpoint: string | null; liveUrl: string | null;
} | null> {
  const rows = await sql.query<CloudSessionRow>(
    "select provider_session_id,ws_endpoint_enc,live_url_enc from mind_hyperbrowser_cloud_sessions where user_id=$1 and worker_session_id=$2",
    [owner, id],
  );
  const row = rows[0];
  if (!row) return null;
  const wsEndpoint = decryptSecret(row.ws_endpoint_enc);
  const liveUrl = decryptSecret(row.live_url_enc);
  return {
    providerId: sessionId(row.provider_session_id),
    wsEndpoint: wsEndpoint ? safeWsEndpoint(wsEndpoint) : null,
    liveUrl: liveUrl ? safeLiveUrl(liveUrl) : null,
  };
}

async function storeCloudSession(sql: Sql, owner: string, id: string, providerId: string, wsEndpoint: string, liveUrl: string): Promise<void> {
  const rows = await sql.query<{ worker_session_id: string }>(
    `insert into mind_hyperbrowser_cloud_sessions
      (user_id,worker_session_id,provider_session_id,ws_endpoint_enc,live_url_enc,status,created_at)
     values($1,$2,$3,$4,$5,'active',now())
     on conflict do nothing
     returning worker_session_id`,
    [owner, id, providerId, encryptSecret(wsEndpoint).ciphertext, encryptSecret(liveUrl).ciphertext],
  );
  if (!rows.length) throw new Error("The cloud session already has a saved identity and cannot be replaced.");
}

async function deleteCloudSession(sql: Sql, owner: string, id: string): Promise<void> {
  await sql.query("delete from mind_hyperbrowser_cloud_sessions where user_id=$1 and worker_session_id=$2", [owner, id]);
}

async function updateLiveUrl(sql: Sql, owner: string, id: string, liveUrl: string): Promise<void> {
  await sql.query(
    "update mind_hyperbrowser_cloud_sessions set live_url_enc=$3,status='active' where user_id=$1 and worker_session_id=$2",
    [owner, id, encryptSecret(liveUrl).ciphertext],
  );
}

async function screenshot(page: Page): Promise<ManagedFrame> {
  const current = new URL(page.url());
  const image = (await page.screenshot({ type: "jpeg", quality: 62, animations: "disabled", timeout: 8_000 })).toString("base64");
  if (image.length > 554_000 || !image.startsWith("/9j/")) throw new Error("The browser screenshot exceeded the safe display limit.");
  return { image, path: current.pathname || "/" };
}

async function withPage<T>(
  endpoint: string,
  origin: string,
  connect: ConnectBrowser,
  work: (page: Page, blocked: { value: boolean }) => Promise<T>,
): Promise<T> {
  const browser = await connect(endpoint);
  let context: BrowserContext | undefined;
  try {
    context = browser.contexts()[0] ?? await browser.newContext();
    const page = context.pages()[0] ?? await context.newPage();
    page.setDefaultTimeout(8_000);
    const blocked = { value: false };
    await context.route("**/*", async route => {
      const request = route.request();
      let target: URL;
      try {
        target = new URL(request.url());
      } catch {
        blocked.value = true;
        await route.abort();
        return;
      }
      if ((target.protocol === "http:" || target.protocol === "https:")
        && (isLocalHostname(target.hostname) || isPrivateAddressLiteral(target.hostname))) {
        blocked.value = true;
        await route.abort();
        return;
      }
      if (request.isNavigationRequest()) {
        try {
          const frame = request.frame();
          if (frame.parentFrame() === null && (target.protocol !== "https:" || target.origin !== origin)) {
            blocked.value = true;
            await route.abort();
            return;
          }
        } catch {
          blocked.value = true;
          await route.abort();
          return;
        }
      }
      await route.continue();
    });
    return await work(page, blocked);
  } finally {
    if (context && typeof context.unroute === "function") await context.unroute("**/*").catch(() => undefined);
    await browser.close().catch(() => undefined);
  }
}

export type HyperbrowserCloudDependencies = { request?: JsonRequest; connect?: ConnectBrowser };

/**
 * Ephemeral hosted browser adapter. The app reconnects over CDP per action;
 * browser execution remains in Hyperbrowser's cloud and needs no app-owned VM.
 */
export function createHyperbrowserCloudWorker(input: {
  sql: Sql; owner: string; apiKey: string; dependencies?: HyperbrowserCloudDependencies;
}) {
  const { sql, owner, apiKey } = input;
  const request = input.dependencies?.request ?? defaultJsonRequest;
  const connect = input.dependencies?.connect ?? (endpoint => chromium.connectOverCDP(endpoint));

  return async (
    id: string,
    action: BrowserInput,
    target?: string,
    _expires?: number,
    currentPhase: BrowserPhase = "managed",
    approvedOrigin?: string,
  ): Promise<{ phase: "managed" | "manual" | "closed"; frame?: ManagedFrame; refusedLink?: boolean; liveUrl?: string }> => {
    if (action.action === "start") {
      if (!target || !approvedOrigin) throw new Error("Approve a website before creating the cloud browser.");
      const createdReply = await requestHyperbrowser(request, "POST", "/api/session", apiKey, {
        timeoutMinutes: SESSION_TIMEOUT_MINUTES,
        screen: SCREEN,
        allowInternetAccess: true,
        denyOut: [...HYPERBROWSER_DENY_OUT],
        useStealth: false,
        useProxy: false,
        solveCaptchas: false,
        acceptCookies: false,
        enableWebRecording: false,
        enableVideoWebRecording: false,
        enableLogCapture: false,
      });
      const created = parseObject(createdReply.data);
      const providerId = sessionId(created.id);
      const wsEndpoint = safeWsEndpoint(created.wsEndpoint);
      const liveUrl = safeLiveUrl(created.liveUrl);
      if (!providerId || !wsEndpoint || !liveUrl || created.status !== "active") {
        if (providerId && created.status === "active") {
          await requestHyperbrowser(request, "PUT", `/api/session/${encodeURIComponent(providerId)}/stop`, apiKey).catch(() => undefined);
        }
        throw Object.assign(new Error("Hyperbrowser did not return a usable cloud session; an invalid or incomplete provider session was stopped where possible."), { answered: true });
      }
      if (new URL(target).origin !== approvedOrigin) {
        await requestHyperbrowser(request, "PUT", `/api/session/${encodeURIComponent(providerId)}/stop`, apiKey).catch(() => undefined);
        throw new Error("The browser destination no longer matches the approved origin.");
      }
      try {
        await storeCloudSession(sql, owner, id, providerId, wsEndpoint, liveUrl);
      } catch {
        await requestHyperbrowser(request, "PUT", `/api/session/${encodeURIComponent(providerId)}/stop`, apiKey).catch(() => undefined);
        throw new Error("The cloud session could not be safely saved. It was stopped where possible.");
      }
      const frame = await withPage(wsEndpoint, approvedOrigin, connect, async page => {
        await page.goto(target, { waitUntil: "domcontentloaded", timeout: 12_000 });
        return screenshot(page);
      });
      return { phase: "managed", frame };
    }

    const saved = await readCloudSession(sql, owner, id);
    if (!saved) {
      if (action.action === "stop") return { phase: "closed" };
      throw new Error("The cloud browser session credentials are unavailable. Check or close the session.");
    }

    if (action.action === "stop") {
      if (!saved.providerId) {
        await sql.query(
          "update mind_hyperbrowser_cloud_sessions set status='uncertain' where user_id=$1 and worker_session_id=$2",
          [owner, id],
        );
        throw new Error("The provider session identity is unavailable. Its stop state cannot be confirmed.");
      }
      await sql.query(
        "update mind_hyperbrowser_cloud_sessions set status='stopping' where user_id=$1 and worker_session_id=$2",
        [owner, id],
      );
      try {
        await requestHyperbrowser(request, "PUT", `/api/session/${encodeURIComponent(saved.providerId)}/stop`, apiKey);
      } catch (error) {
        if ((error as { status?: number })?.status !== 404) {
          await sql.query(
            "update mind_hyperbrowser_cloud_sessions set status='uncertain' where user_id=$1 and worker_session_id=$2",
            [owner, id],
          );
          throw error;
        }
      }
      await deleteCloudSession(sql, owner, id);
      return { phase: "closed" };
    }

    const savedLiveUrl = safeLiveUrl(saved.liveUrl);
    if (!saved.providerId || !saved.wsEndpoint) {
      throw new Error("The cloud browser session credentials are unavailable. Check or close the session.");
    }
    if (action.action === "takeover" && !savedLiveUrl) {
      throw new Error("The saved browser live-view URL is invalid; manual takeover was refused.");
    }
    if (!approvedOrigin) throw new Error("The approved website is no longer available for this session.");

    if (action.action === "recover") {
      let statusReply: JsonReply;
      try {
        statusReply = await requestHyperbrowser(
          request, "GET", `/api/session/${encodeURIComponent(saved.providerId)}?liveViewTtlSeconds=3600`, apiKey,
        );
      } catch (error) {
        if ((error as { status?: number })?.status === 404) {
          await deleteCloudSession(sql, owner, id);
          return { phase: "closed" };
        }
        throw error;
      }
      const status = parseObject(statusReply.data);
      if (status.status === "closed" || status.status === "error") {
        await deleteCloudSession(sql, owner, id);
        return { phase: "closed" };
      }
      if (status.status !== "active") throw new Error("Hyperbrowser session state is not confirmed.");
      const liveUrl = safeLiveUrl(status.liveUrl) ?? safeLiveUrl(saved.liveUrl);
      if (!liveUrl) throw new Error("The provider did not return a valid live-view URL.");
      await updateLiveUrl(sql, owner, id, liveUrl);
      const state = await withPage(saved.wsEndpoint, approvedOrigin, connect, async page => ({
        frame: await screenshot(page),
        refusedLink: false,
      }));
      return { phase: currentPhase === "manual" ? "manual" : "managed", ...state,
        ...(currentPhase === "manual" ? { liveUrl } : {}) };
    }

    return withPage(saved.wsEndpoint, approvedOrigin, connect, async (page, blocked) => {
      if (action.action === "follow" && typeof action.x === "number" && typeof action.y === "number") {
        await page.mouse.click(action.x, action.y);
        await page.waitForLoadState("domcontentloaded", { timeout: 4_000 }).catch(() => undefined);
      } else if (action.action === "scroll" && typeof action.delta === "number") {
        await page.mouse.wheel(0, action.delta);
      }
      const frame = ["takeover", "handback", "frame", "follow", "scroll"].includes(action.action)
        ? await screenshot(page) : undefined;
      const phase = action.action === "takeover" ? "manual"
        : action.action === "handback" ? "managed"
        : currentPhase === "manual" ? "manual" : "managed";
      return { phase, frame, refusedLink: action.action === "follow" && blocked.value,
        ...(action.action === "takeover" && savedLiveUrl ? { liveUrl: savedLiveUrl } : {}) };
    });
  };
}
