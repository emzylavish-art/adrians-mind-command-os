import { replaceControlChars } from "./control-chars.ts";
import { nativeConnectorLabels, selectNativeNotionWorkspace, type NativeRead } from "./native-connector-read.ts";
import type { StoredConnection } from "./connectors/store.ts";
import { identityFromGoogleUserinfo } from "./connectors/google-account.server.ts";

export type NativeReadResult = { ok: boolean; text: string };
type ReadDeps = { fetch: typeof fetch; stillAuthorized: () => Promise<boolean>; now?: () => Date; signal?: AbortSignal; onDispatch?: () => void; circuits?: import("./integration-resilience.ts").CircuitRegistry };
const allowedScopes: Record<Exclude<NativeRead["connector"], "notion">, string[]> = {
  gmail: ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.modify", "https://mail.google.com/"],
  google_drive: ["https://www.googleapis.com/auth/drive.readonly", "https://www.googleapis.com/auth/drive", "https://www.googleapis.com/auth/drive.metadata.readonly", "https://www.googleapis.com/auth/drive.metadata"],
  google_calendar: ["https://www.googleapis.com/auth/calendar", "https://www.googleapis.com/auth/calendar.readonly", "https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/calendar.events.readonly"],
  youtube: ["https://www.googleapis.com/auth/youtube.readonly", "https://www.googleapis.com/auth/youtube.force-ssl", "https://www.googleapis.com/auth/youtube"],
};
const safeText = (value: unknown, limit = 220) => typeof value === "string" ? replaceControlChars(value, " ").slice(0, limit) : "";
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const rows = (value: unknown) => Array.isArray(value) ? value.slice(0, 10).map(object) : [];
const fail = (text: string): NativeReadResult => ({ ok: false, text });
class ReadError extends Error {}

async function limitedJson(response: Response): Promise<Record<string, unknown>> {
  if (!response.body) throw new ReadError("The service returned no readable response.");
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let bytes = 0, text = "";
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > 512_000) { await reader.cancel(); throw new ReadError("The service response exceeded the bounded read limit."); }
      text += decoder.decode(next.value, { stream: true });
    }
    text += decoder.decode();
    let json: unknown;
    try { json = JSON.parse(text); } catch {
      // The status line already arrived: an unreadable 2xx body is a shape
      // defect, not a transport outage, so refuse it as a local ReadError guard.
      throw new ReadError("The service returned an unexpected response.");
    }
    if (!json || typeof json !== "object" || Array.isArray(json)) throw new ReadError("The service returned an unexpected response.");
    return json as Record<string, unknown>;
  } finally { reader.releaseLock(); }
}

function notionTitle(item: Record<string, unknown>) {
  const properties = object(item.properties);
  const title = Array.isArray(item.title) ? item.title : Object.values(properties).map(object).find(p => Array.isArray(p.title))?.title;
  return (Array.isArray(title) ? title.map(part => safeText(object(part).plain_text, 100)).join("").slice(0, 220) : "") || "Untitled";
}
function providerLink(raw: unknown, host: string) {
  if (typeof raw !== "string") return "";
  try { const url = new URL(raw); return url.protocol === "https:" && !url.username && !url.password && (url.hostname === host || url.hostname.endsWith("." + host)) ? url.href : ""; }
  catch { return ""; }
}

/** Explicit user-requested reads. Every network destination/method is fixed here.
 * No provider result is passed to a language model or interpreted as a command.
 * The caller supplies the current owner grant and rechecks that grant before every request.
 */
export async function executeNativeRead(owner: string, request: NativeRead, grant: StoredConnection, token: string, deps: ReadDeps): Promise<NativeReadResult> {
  const label = nativeConnectorLabels[request.connector];
  if (!owner?.trim() || !label || grant.ownerId !== owner || grant.connector !== request.connector || !token || request.query.length > 200) return fail("The requested service or account is not authorized. Nothing was called.");
  const account = safeText(grant.accountLabel || grant.workspaceName || label);
  if (request.connector !== "notion") {
    const scopes = new Set((grant.scopes ?? "").split(/\s+/));
    if (!grant.externalAccountId || !allowedScopes[request.connector].some(scope => scopes.has(scope))) return fail(label + " requires a verified account and read permission. Reconnect in Plugins.");
  } else if (!grant.workspaceId) return fail("Choose an authorized Notion workspace in Plugins first.");

  // A connector whose reads keep failing is paused per owner until its cooldown;
  // an open breaker prevents every request for this read.
  const circuits = deps.circuits;
  const circuitKey = "owner:" + owner + ":oauth:" + request.connector;
  const admit = () => {
    if (!circuits) return;
    const admitted = circuits.admit(circuitKey);
    if (!admitted.allowed) throw new ReadError(label + " is paused after repeated upstream failures. Nothing was read. Try again explicitly after " + (admitted.retryAt ?? "the cooldown") + ".");
  };
  let recordedFailure = false;
  // A local authorization recheck failure (halt storage or token store throw) is
  // a local guard, not an upstream outage: treat it as "no longer authorized".
  const authorizedNow = async () => {
    try {
      if (deps.signal?.aborted) return false;
      const ok = await deps.stillAuthorized();
      return Boolean(ok && !deps.signal?.aborted);
    } catch { return false; }
  };
  const get = async (url: URL, body?: Record<string, unknown>) => {
    if (!await authorizedNow()) throw new ReadError("The connection, cancellation or emergency-stop state changed. No further request was sent.");
    const timeout = AbortSignal.timeout(10_000);
    const signal = deps.signal ? AbortSignal.any([deps.signal, timeout]) : timeout;
    // A local dispatch callback failure before any request leaves this process
    // is not an upstream outage; surface it as a local ReadError guard instead.
    try { deps.onDispatch?.(); }
    catch { throw new ReadError("The read dispatch could not be recorded locally. Nothing was read."); }
    const response = await deps.fetch(url.href, { method: body ? "POST" : "GET", redirect: "error", cache: "no-store", signal,
      headers: { authorization: "Bearer " + token, accept: "application/json", ...(body ? { "content-type": "application/json", "Notion-Version": "2022-06-28" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!response.ok) {
      // An auth refusal or a client error is not an upstream outage, but the
      // service did answer: release any half-open trial lease.
      if (response.status === 429 || response.status >= 500 || response.status === 408) {
        recordedFailure = true;
        circuits?.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") ?? null : null });
      } else {
        circuits?.success(circuitKey);
      }
      throw new ReadError(label + " refused the read (HTTP " + response.status + "). Check its authorization and quota.");
    }
    return limitedJson(response);
  };
  try {
    admit();
    let lines: string[] = [], more = false;
    if (request.connector === "notion") {
      // Notion search is a POST for a read-only operation; the route and body are fixed.
      const data = await get(new URL("https://api.notion.com/v1/search"), { query: request.query, page_size: 10 });
      if (!Array.isArray(data.results)) throw new ReadError("Notion did not return a search result.");
      lines = rows(data.results).map(item => notionTitle(item) + (providerLink(item.url, "notion.so") ? " — " + providerLink(item.url, "notion.so") : ""));
      more = data.has_more === true;
    } else {
      const identity = identityFromGoogleUserinfo(await get(new URL("https://openidconnect.googleapis.com/v1/userinfo")));
      if (!identity.subject || identity.subject !== grant.externalAccountId) {
        // Google answered 2xx for userinfo; an account mismatch is a local guard,
        // not an outage, so a half-open trial lease is released.
        if (!recordedFailure) circuits?.success(circuitKey);
        return fail(label + " returned a different or unverifiable account. No resource read was made.");
      }
      if (request.connector === "google_drive") {
        const url = new URL("https://www.googleapis.com/drive/v3/files");
        const term = request.query.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
        url.search = new URLSearchParams({ pageSize: "10", fields: "nextPageToken,files(id,name,mimeType,webViewLink)", q: "trashed = false" + (term ? " and name contains '" + term + "'" : ""), orderBy: "modifiedTime desc" }).toString();
        const data = await get(url);
        if (!Array.isArray(data.files) && data.files !== undefined) throw new ReadError("Drive did not return file metadata.");
        lines = rows(data.files).map(item => (safeText(item.name) || "Untitled file") + (providerLink(item.webViewLink, "google.com") ? " — " + providerLink(item.webViewLink, "google.com") : ""));
        more = Boolean(data.nextPageToken);
      } else if (request.connector === "google_calendar") {
        const url = new URL("https://www.googleapis.com/calendar/v3/calendars/primary/events");
        url.search = new URLSearchParams({ timeMin: (deps.now?.() ?? new Date()).toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "10", fields: "nextPageToken,items(summary,start,end,htmlLink)" }).toString();
        const data = await get(url);
        if (!Array.isArray(data.items) && data.items !== undefined) throw new ReadError("Calendar did not return event metadata.");
        lines = rows(data.items).map(item => { const start = object(item.start); return (safeText(start.dateTime || start.date, 48) || "Time unreported") + " · " + (safeText(item.summary) || "Untitled event") + (providerLink(item.htmlLink, "google.com") ? " — " + providerLink(item.htmlLink, "google.com") : ""); });
        more = Boolean(data.nextPageToken);
      } else if (request.connector === "youtube") {
        const url = new URL("https://www.googleapis.com/youtube/v3/channels");
        url.search = new URLSearchParams({mine:"true",part:"snippet",maxResults:"10",fields:"nextPageToken,items(id,snippet/title,snippet/customUrl)"}).toString();
        const data = await get(url);
        if (!Array.isArray(data.items) && data.items !== undefined) throw new ReadError("YouTube did not return channel metadata.");
        lines = rows(data.items).map(item => { const snippet = object(item.snippet); const id = safeText(item.id, 100); return (safeText(snippet.title) || "Untitled channel") + (/^[A-Za-z0-9_-]{1,100}$/.test(id) ? " — https://www.youtube.com/channel/" + id : ""); });
        more = Boolean(data.nextPageToken);
      } else {
        const url = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages");
        url.search = new URLSearchParams({ maxResults: "5", q: request.query || "in:inbox" }).toString();
        const data = await get(url);
        if (!Array.isArray(data.messages) && data.messages !== undefined) throw new ReadError("Gmail did not return message metadata.");
        for (const item of rows(data.messages).slice(0, 5)) {
          const id = safeText(item.id);
          if (!/^[A-Za-z0-9_-]{1,200}$/.test(id)) throw new ReadError("Gmail returned an invalid message reference.");
          const detail = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages/" + encodeURIComponent(id));
          detail.search = new URLSearchParams({ format: "metadata", metadataHeaders: "Subject", fields: "id,snippet,payload/headers" }).toString();
          const message = await get(detail);
          const headers = object(message.payload).headers;
          const subject = Array.isArray(headers) ? headers.map(object).find(h => h.name === "Subject")?.value : undefined;
          lines.push((safeText(subject) || "No subject") + " — " + (safeText(message.snippet, 300) || "No preview returned"));
        }
        more = Boolean(data.nextPageToken);
      }
    }
    if (!await authorizedNow()) {
      if (!recordedFailure) circuits?.success(circuitKey);
      return fail("The authorization or cancellation state changed before the result could be returned.");
    }
    circuits?.success(circuitKey);
    return { ok: true, text: label + " · " + account + "\n" + (lines.length ? lines.length + " matching " + (request.connector === "gmail" ? "message previews" : "records") + ":\n" + lines.map(line => "- " + line).join("\n") : "No matching records on this read.") + (more ? "\nMore records are available; this is a bounded first page." : "") + "\nRead-only connector result; no external data was changed." };
  } catch (error) {
    // Only transport failures (not our own ReadError guards) count as an outage.
    // A ReadError guard or a shape defect after a 2xx answer is not an outage:
    // release the trial lease so the next call is not blocked. A paused-stage
    // refusal must never be treated as success (that would close an open breaker).
    if (!(error instanceof ReadError)) {
      // A caller-owned cancellation (not our own 10s deadline timeout) is not an
      // upstream outage: it releases the admitted lease instead of recording one.
      const callerAborted = deps.signal?.aborted === true;
      if (callerAborted) circuits?.success(circuitKey);
      else {
        recordedFailure = true;
        circuits?.failure(circuitKey, { status: null });
      }
    } else if (!recordedFailure && !/is paused after repeated upstream failures/.test(error.message)) {
      // A local guard (account mismatch, shape defect after a 2xx answer, stalled
      // state) never recorded a failure, so release any half-open trial lease.
      // Never do this after a recorded 5xx/429 or an open-circuit refusal.
      circuits?.success(circuitKey);
    }
    return fail(error instanceof ReadError ? error.message : label + " could not complete the read. No complete result was recorded.");
  }
}

/** Shared authenticated execution boundary; callers independently verify the current session owner. */
export async function readAuthorizedNativeConnector(ownerId: string, request: NativeRead, notionWorkspaceId?: unknown, signal?: AbortSignal, onDispatch?: () => void): Promise<NativeReadResult> {
  if (!ownerId?.trim() || !request || !Object.hasOwn(nativeConnectorLabels, request.connector) || typeof request.query !== "string" || request.query.length > 200) return fail("Invalid account or connector request. Nothing was called.");
  const { readHaltState } = await import("./halt.server.ts");
  if (signal?.aborted || await readHaltState(ownerId) !== "off") return fail("Execution is stopped or unavailable. Nothing was called.");
  const { allowSharedMindRequest } = await import("./rate-limit.server.ts");
  if (!await allowSharedMindRequest("operator-native-read", ownerId, 8)) return fail("Too many connector requests. Try again shortly.");
  const { resolveOAuthAccessToken } = await import("./connectors/token-refresh.ts");
  let workspaceId: string|undefined;
  if (request.connector === "notion") {
    try {
      const {hasDurableOAuthStore,listDurableNotionWorkspaces}=await import("./connectors/durable-oauth.server.ts");
      const {localNotionWorkspaces}=await import("./connectors/store.ts");
      const available=hasDurableOAuthStore()?await listDurableNotionWorkspaces(ownerId):localNotionWorkspaces(ownerId);
      const selected=selectNativeNotionWorkspace(notionWorkspaceId,available);
      if(!selected.ok)return fail(selected.error);
      workspaceId=selected.workspaceId;
    } catch { return fail("Current Notion workspace authorization could not be verified. Nothing was called."); }
  }
  if (signal?.aborted) return fail("Stopped. Nothing was called.");
  const grant = await resolveOAuthAccessToken({ ownerId, connector: request.connector, workspaceId });
  if (!grant.ok) return fail(grant.error + " Open Plugins to review this connection.");
  const { sharedIntegrationCircuits } = await import("./integration-resilience.ts");
  const result = await executeNativeRead(ownerId, request, grant.grant, grant.token, {
    fetch: globalThis.fetch, signal, onDispatch, circuits: sharedIntegrationCircuits,
    stillAuthorized: async () => {
      if (signal?.aborted || await readHaltState(ownerId) !== "off") return false;
      const latest = await resolveOAuthAccessToken({ ownerId, connector: request.connector, workspaceId });
      return !signal?.aborted && latest.ok && latest.grant.ownerId === ownerId && latest.grant.connectedAt === grant.grant.connectedAt &&
        latest.grant.grantGeneration === grant.grant.grantGeneration && latest.grant.externalAccountId === grant.grant.externalAccountId &&
        latest.grant.workspaceId === grant.grant.workspaceId && latest.token === grant.token;
    },
  });
  try {
    const { randomUUID } = await import("node:crypto");
    const { writeToolRun } = await import("./notion-record.ts");
    const { getSql } = await import("../db.ts");
    await writeToolRun(await getSql(), ownerId, { id: randomUUID(), tool: request.connector, action: "read", ok: result.ok, detail: result.ok ? "Read completed." : "Read not completed." });
  } catch { /* No query text, credentials or private records in audit. */ }
  return result;
}

/** Read a saved chat's exact workspace selection. New or temporary chats may use only an unambiguous single grant. */
export async function nativeNotionScope(ownerId:string,chatId:unknown,expected?:unknown):Promise<{ok:true;workspaceId?:string}|{ok:false;error:string}> {
 if(!ownerId?.trim())return {ok:false,error:"Sign in is required. Nothing was called."};
 if(chatId===undefined||chatId===null||chatId==="")return {ok:true,workspaceId:typeof expected==="string"?expected:undefined};
 if(typeof chatId!=="string"||chatId.length>160)return {ok:false,error:"Invalid conversation identity. Nothing was called."};
 try {
  const {getSql}=await import("../db.ts");
  const {readSnapshot}=await import("./store.ts");
  const {normalizeWorkspace}=await import("./workspace.ts");
  const ws=normalizeWorkspace(await readSnapshot(await getSql(),ownerId));
  const chat=ws.chats.find(row=>row.id===chatId);
  if(chat?.archived||(ws.deletedChatIds||[]).includes(chatId))return {ok:false,error:"The original conversation is unavailable. Nothing was called."};
  if(!chat)return {ok:true};
  if(expected!==undefined&&expected!==chat.notionWorkspaceId)return {ok:false,error:"The conversation's Notion workspace changed. Review the current selection."};
  return {ok:true,workspaceId:chat.notionWorkspaceId};
 }catch{return {ok:false,error:"The original conversation scope could not be verified. Nothing was called."};}
}
