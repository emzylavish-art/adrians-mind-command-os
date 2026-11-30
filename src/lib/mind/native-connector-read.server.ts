import type { NativeRead } from "./native-connector-read.ts";
import type { StoredConnection } from "./connectors/store.ts";
import { identityFromGoogleUserinfo } from "./connectors/google-account.server.ts";

export type NativeReadResult = { ok: boolean; text: string };
type ReadDeps = { fetch: typeof fetch; stillAuthorized: () => Promise<boolean>; now?: () => Date };
const names = { notion: "Notion", gmail: "Gmail", google_drive: "Google Drive", google_calendar: "Google Calendar" } as const;
const allowedScopes: Record<Exclude<NativeRead["connector"], "notion">, string[]> = {
  gmail: ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.modify", "https://mail.google.com/"],
  google_drive: ["https://www.googleapis.com/auth/drive.readonly", "https://www.googleapis.com/auth/drive", "https://www.googleapis.com/auth/drive.metadata.readonly", "https://www.googleapis.com/auth/drive.metadata"],
  google_calendar: ["https://www.googleapis.com/auth/calendar", "https://www.googleapis.com/auth/calendar.readonly", "https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/calendar.events.readonly"],
};
const safeText = (value: unknown, limit = 220) => typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, limit) : "";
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
    const json: unknown = JSON.parse(text);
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
  const label = names[request.connector];
  if (!label || grant.ownerId !== owner || grant.connector !== request.connector || !token || request.query.length > 200) return fail("The requested service or account is not authorized. Nothing was called.");
  const account = safeText(grant.accountLabel || grant.workspaceName || label);
  if (request.connector !== "notion") {
    const scopes = new Set((grant.scopes ?? "").split(/\s+/));
    if (!grant.externalAccountId || !allowedScopes[request.connector].some(scope => scopes.has(scope))) return fail(label + " requires a verified account and read permission. Reconnect in Plugins.");
  } else if (!grant.workspaceId) return fail("Choose an authorized Notion workspace in Plugins first.");

  const get = async (url: URL, body?: Record<string, unknown>) => {
    if (!await deps.stillAuthorized()) throw new ReadError("The connection or emergency-stop state changed. No further request was sent.");
    const response = await deps.fetch(url.href, { method: body ? "POST" : "GET", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000),
      headers: { authorization: "Bearer " + token, accept: "application/json", ...(body ? { "content-type": "application/json", "Notion-Version": "2022-06-28" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!response.ok) throw new ReadError(label + " refused the read (HTTP " + response.status + "). Check its authorization and quota.");
    return limitedJson(response);
  };
  try {
    let lines: string[] = [], more = false;
    if (request.connector === "notion") {
      // Notion search is a POST for a read-only operation; the route and body are fixed.
      const data = await get(new URL("https://api.notion.com/v1/search"), { query: request.query, page_size: 10 });
      if (!Array.isArray(data.results)) throw new ReadError("Notion did not return a search result.");
      lines = rows(data.results).map(item => notionTitle(item) + (providerLink(item.url, "notion.so") ? " — " + providerLink(item.url, "notion.so") : ""));
      more = data.has_more === true;
    } else {
      const identity = identityFromGoogleUserinfo(await get(new URL("https://openidconnect.googleapis.com/v1/userinfo")));
      if (!identity.subject || identity.subject !== grant.externalAccountId) return fail(label + " returned a different or unverifiable account. No resource read was made.");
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
    if (!await deps.stillAuthorized()) return fail("The authorization changed before the result could be returned.");
    return { ok: true, text: label + " · " + account + "\n" + (lines.length ? lines.length + " matching " + (request.connector === "gmail" ? "message previews" : "records") + ":\n" + lines.map(line => "- " + line).join("\n") : "No matching records on this read.") + (more ? "\nMore records are available; this is a bounded first page." : "") + "\nRead-only connector result; no external data was changed." };
  } catch (error) { return fail(error instanceof ReadError ? error.message : label + " could not complete the read. No complete result was recorded."); }
}
