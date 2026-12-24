import type { NotionWriteOutcome } from "./notion-write-receipt.ts";
import { classifyNotionFailure, type NotionFailureEvidence, type NotionOperation as NotionOperationKind } from "./notion-operation-status.ts";
import { createHash, randomUUID } from "node:crypto";
import type { NotionOperation, NotionOperationStore } from "./notion-operation-store.ts";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { localDataPath } from "../local-data.ts";
import { sharedIntegrationCircuits, type CircuitRegistry } from "./integration-resilience.ts";
import { readCappedBody } from "./mcp/http-body.ts";

export const MAX_NOTION_RESPONSE_BYTES = 1_000_000;

export const NOTION_SETUP =
  "Notion is not connected. Open Plugins, connect your Notion workspace and choose the pages to share. Nothing was searched or updated. The secret is not shown here.";

export type NotionPage = { id: string; title: string; url: string; kind: "page" | "database" };

export type NotionIntent =
  | { action: "search"; query: string }
  | { action: "read"; query: string }
  | { action: "append"; query: string; note: string }
  | { action: "unclear" };

export type NotionTurn = {
  failure?: NotionFailureEvidence;
  workspaceId?: string;
  grantGeneration?: string;
  statusSaved?: boolean;
  ok: boolean;
  state: "unconfigured" | "disconnected" | "connected";
  action: string;
  needsConfirmation: boolean;
  ambiguous: boolean;
  pages: NotionPage[];
  content: string;
  error: string;
  wrote: boolean;
  verified: boolean;
  /** Exact provider block ID, only supplied after its parent and contents were read back. */
  verifiedBlockId?: string;
  operationId?: string;
  executionId?: string;
  errorCode?: "permission_required" | "reconnect_required" | "rate_limited" | "unavailable" | "not_found" | "storage_unavailable" | "selection_changed";
  httpStatus?: number;
  recovery?: "reconnect" | "retry_read" | "verify_existing" | "confirm" | "permissions" | "page_unavailable" | "workspace_removed";
  outcome?: "not_dispatched" | "rejected" | "accepted" | "uncertain" | "verified";
  nextCursor?: string | null;
  writeOutcome?: NotionWriteOutcome;
};

type NotionResponse = { ok: boolean; status: number; json: () => Promise<unknown>; text?: () => Promise<string>; body?: ReadableStream<Uint8Array> | null; headers?: Pick<Headers, "get"> };
type FetchLike = (url: string, init?: RequestInit) => Promise<NotionResponse>;

let directory = localDataPath("mind-notion");

export function setNotionPrefDirectory(next: string) {
  directory = next;
}

function prefFile(userId: string) {
  return join(directory, `${createHash("sha256").update(userId).digest("hex")}.json`);
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

export function readNotionPref(userId: string): { disabled: boolean; ownerId: string | null } {
  try {
    const file = prefFile(userId);
    if (isSymlink(file)) return { disabled: false, ownerId: null };
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { disabled?: boolean; ownerId?: string };
    return { disabled: parsed.disabled === true, ownerId: typeof parsed.ownerId === "string" ? parsed.ownerId : null };
  } catch {
    return { disabled: false, ownerId: null };
  }
}

export function writeNotionPref(userId: string, disabled: boolean) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = prefFile(userId);
  if (isSymlink(directory) || isSymlink(file)) {
    throw new Error("Refusing to write Notion preferences through a symbolic link.");
  }
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify({ disabled, ownerId: userId }), { encoding: "utf8", mode: 0o600, flag: "wx" });
    renameSync(tmp, file);
  } catch (err) {
    try { rmSync(tmp, { force: true }); } catch { /* best-effort cleanup */ }
    throw err;
  }
}

export function notionConnection(
  token: string | undefined,
  disabled: boolean,
  accessMode: "oauth" | "internal_read_only" = "oauth",
): { state: NotionTurn["state"]; detail: string } {
  if (!token?.trim()) return { state: "unconfigured", detail: NOTION_SETUP };
  if (disabled) return { state: "disconnected", detail: "Notion is disconnected for this workspace. The server secret stays hidden. Nothing is called." };
  if (accessMode === "internal_read_only") return { state: "connected", detail: "The owner-only server integration is connected for read-only search and page reads. Page writes require a separate workspace OAuth grant and reviewed approval." };
  return { state: "connected", detail: "A Notion OAuth authorization is saved on the server. Page access and write permission are checked when used. A page change waits for confirmation." };
}

export function parseNotionIntent(text: string): NotionIntent {
  const raw = text.trim();
  const lower = raw.toLowerCase();
  if (!/\bnotion\b/.test(lower)) return { action: "unclear" };
  if (/\b(append|add|update|write)\b/.test(lower)) {
    const note = raw.match(/\b(?:append|add|write)\s+([\s\S]+?)\s+(?:to|onto)\s+(?:the\s+)?Notion\b/i)?.[1]?.trim()
      ?? raw.match(/\b(?:append|add|write)\s+([\s\S]+?)\s+(?:to|onto)\b/i)?.[1]?.trim();
    const query = raw.match(/\b(?:page|about|called|titled)\s+(.+?)(?:\.|$)/i)?.[1]?.trim() || raw.replace(/\bnotion\b/gi, "").trim();
    return { action: "append", query: query.slice(0, 200), note: note || raw };
  }
  if (/\b(read|open|show)\b/.test(lower)) {
    const query = raw.match(/\b(?:page|about|called|titled)\s+(.+?)(?:\.|$)/i)?.[1]?.trim() || raw.replace(/\bnotion\b/gi, "").trim();
    return { action: "read", query: query.slice(0, 200) };
  }
  if (/\b(search|find)\b/.test(lower)) {
    const query = raw.replace(/^.*\b(?:for|about)\s+/i, "").replace(/\bnotion\b/gi, "").trim();
    return { action: "search", query: (query || raw).slice(0, 200) };
  }
  return { action: "unclear" };
}

function titleFrom(item: Record<string, unknown>): string {
  if (Array.isArray(item.title)) {
    const text = item.title.map((part) => (part && typeof part === "object" && "plain_text" in part ? String(part.plain_text ?? "") : "")).join("").trim();
    if (text) return text;
  }
  const properties = item.properties;
  if (properties && typeof properties === "object") {
    for (const prop of Object.values(properties as Record<string, unknown>)) {
      if (!prop || typeof prop !== "object" || !("title" in prop) || !Array.isArray(prop.title)) continue;
      const text = prop.title.map((part) => (part && typeof part === "object" && "plain_text" in part ? String(part.plain_text ?? "") : "")).join("").trim();
      if (text) return text;
    }
  }
  return item.object === "database" ? "Untitled database" : "Untitled";
}

export function pagesFromSearch(body: unknown): NotionPage[] {
  if (!body || typeof body !== "object" || !Array.isArray((body as { results?: unknown }).results)) return [];
  const pages: NotionPage[] = [];
  for (const item of (body as { results: unknown[] }).results) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (row.object !== "page" && row.object !== "database") continue;
    const id = typeof row.id === "string" ? row.id : "";
    const url = typeof row.url === "string" && /^https:\/\//.test(row.url) ? row.url : "";
    if (!id || !url) continue;
    pages.push({ id, title: titleFrom(row).slice(0, 180), url, kind: row.object });
  }
  return pages;
}

function blockText(body: unknown): string {
  if (!body || typeof body !== "object" || !Array.isArray((body as { results?: unknown }).results)) return "";
  const lines: string[] = [];
  for (const item of (body as { results: unknown[] }).results) {
    if (!item || typeof item !== "object") continue;
    const block = item as Record<string, unknown>;
    const type = typeof block.type === "string" ? block.type : "";
    const payload = type ? block[type] : null;
    const rich = payload && typeof payload === "object" && "rich_text" in payload ? payload.rich_text : null;
    if (!Array.isArray(rich)) continue;
    const line = rich.map((part) => (part && typeof part === "object" && "plain_text" in part ? String(part.plain_text ?? "") : "")).join("").trim();
    if (line) lines.push(line);
  }
  return lines.join("\n");
}

export function textFromBlocks(body: unknown): string {
  return blockText(body).slice(0, 4000);
}

function empty(state: NotionTurn["state"], action: string, error: string): NotionTurn {
  return { ok: false, state, action, needsConfirmation: false, ambiguous: false, pages: [], content: "", error, wrote: false, verified: false };
}

type NotionCallFailure = { ok: false; error: string; errorCode: NonNullable<NotionTurn["errorCode"]>; httpStatus?: number; uncertain: boolean; body?: unknown };

export const notionTurnCircuitKey = (ownerId?: string) => (ownerId ? "owner:" + ownerId + ":notion" : "notion:api");

function defaultNotionBreaker(fetchImpl: FetchLike, ownerId?: string): NotionBreaker {
  // An injected fetchImpl without an explicit registry (tests) stays exempt; the real fetch uses
  // the shared registry on the owner Notion key so one outage pauses every Notion read/write for that owner.
  if (fetchImpl !== (fetch as unknown as FetchLike)) return { circuits: null, key: notionTurnCircuitKey(ownerId) };
  return { circuits: sharedIntegrationCircuits, key: notionTurnCircuitKey(ownerId) };
}

function notionBreaker(circuits: CircuitRegistry | null | undefined, key: string) {
  const admitted = circuits ? circuits.admit(key) : null;
  return admitted && !admitted.allowed ? admitted.retryAt ?? "the cooldown" : null;
}

function isUpstreamNotionStatus(status: number) {
  return status === 429 || status === 408 || status >= 500;
}

async function callNotion(fetchImpl: FetchLike, token: string, path: string, init: RequestInit, breaker?: { circuits: CircuitRegistry | null; key: string }): Promise<{ ok: true; body: unknown } | NotionCallFailure> {
  const circuits = breaker?.circuits ?? null;
  const circuitKey = breaker?.key ?? "";
  const pausedUntil = notionBreaker(circuits, circuitKey);
  if (pausedUntil) {
    return { ok: false, error: "Notion is paused after repeated upstream failures. Nothing was changed. Try again explicitly after " + pausedUntil + ".", errorCode: "rate_limited", uncertain: false };
  }
  let response: NotionResponse;
  try {
    const requestSignal = init.signal ?? AbortSignal.timeout(15_000);
    response = await fetchImpl(`https://api.notion.com/v1${path}`, {
      ...init,
      redirect: "error",
      signal: requestSignal,
      headers: { Authorization: `Bearer ${token}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" },
    });
  } catch {
    circuits?.failure(circuitKey, { status: null });
    const write = init.method === "PATCH";
    return { ok: false, error: write ? "Notion did not return a write result. Its outcome is unknown; check the existing operation before any new write." : "Notion could not be reached. Retry this read when the connection recovers.", errorCode: "unavailable", uncertain: write };
  }
  let body: unknown = null;
  let oversized = false;
  try {
    if (response.body !== undefined && response.text) {
      const capped = await readCappedBody({
        body: response.body,
        headers: { get: (name) => response.headers?.get(name) ?? null },
        text: () => response.text!(),
      }, MAX_NOTION_RESPONSE_BYTES);
      if (capped.ok) body = JSON.parse(capped.text);
      else oversized = true;
    } else body = await response.json();
  } catch (caught) {
    if (response.ok && caught instanceof Error && caught.name === "TimeoutError") {
      // The 2xx status arrived but our own 15 s deadline aborted the body read:
      // an upstream timeout, so record a breaker failure instead of releasing.
      circuits?.failure(circuitKey, { status: null });
      const write = init.method === "PATCH";
      return { ok: false, error: write ? "Notion did not return a write result. Its outcome is unknown; check the existing operation before any new write." : "Notion could not be reached. Retry this read when the connection recovers.", errorCode: "unavailable", uncertain: write };
    }
  }
  if (response.ok && oversized) {
    circuits?.success(circuitKey);
    const write = init.method === "PATCH";
    return { ok: false, error: write ? "Notion returned an oversized write result. Its outcome is unknown; check the existing operation before any new write." : "Notion returned an oversized response. Nothing was changed.", errorCode: "unavailable", httpStatus: response.status, uncertain: write };
  }
  if (!response.ok) {
    const status = response.status;
    if (circuits) {
      if (isUpstreamNotionStatus(status)) {
        circuits.failure(circuitKey, { status, retryAfterHeader: status === 429 ? response.headers?.get("retry-after") ?? null : null });
      } else {
        // A non-retryable client refusal (401/403/404/400) still means Notion
        // answered: close a half-open trial instead of holding its lease.
        circuits.success(circuitKey);
      }
    }
    const errorCode = status === 401 ? "reconnect_required" : status === 403 ? "permission_required" : status === 404 ? "not_found" : status === 429 ? "rate_limited" : "unavailable";
    // Retry-After is advisory, never permission to automatically repeat a write.
    const rawRetry = status === 429 ? response.headers?.get("retry-after") : null;
    const retrySeconds = rawRetry && /^\d{1,9}$/.test(rawRetry) ? Number(rawRetry) : null;
    // Never display arbitrary provider bodies: they can contain credentials or private content.
    const error = status === 401 ? "Notion authorization is invalid or expired. Reconnect the same workspace, then confirm any new write again."
      : status === 403 ? "Notion denied this action. Reconnect the same workspace with permission for this page and action."
      : status === 404 ? "This Notion page is unavailable to the selected workspace. Check its shared pages."
      : status === 429 ? `Notion is rate limited. ${retrySeconds === null ? "Wait" : `Wait at least ${retrySeconds} seconds`} before checking this operation again.`
      : `Notion returned ${status}. Check the existing operation before retrying a write.`;
    return { ok: false, error, errorCode, body, httpStatus: status, uncertain: init.method === "PATCH" && (status === 408 || status === 0 || status >= 500) };
  }
  circuits?.success(circuitKey);
  return { ok: true, body };
}

function failureTurn(action: NotionOperationKind, failed: NotionCallFailure, pages: NotionPage[] = []): NotionTurn {
  return { ...empty("connected", action, failed.error), pages, failure: classifyNotionFailure(action, failed.httpStatus ?? 0, failed.body), errorCode: failed.errorCode, httpStatus: failed.httpStatus,
    recovery: failed.uncertain ? "verify_existing" : failed.errorCode === "permission_required" ? "permissions" : failed.errorCode === "reconnect_required" ? "reconnect" : "retry_read",
    outcome: failed.uncertain ? "uncertain" : "rejected" };
}

function returnedBlockIds(body: unknown): string[] {
  if (!body || typeof body !== "object" || !Array.isArray((body as { results?: unknown }).results)) return [];
  const rows = (body as { results: unknown[] }).results;
  if (rows.length > 100 || !rows.every((row) => row && typeof row === "object" && typeof (row as { id?: unknown }).id === "string" && /^[A-Za-z0-9-]{1,80}$/.test((row as { id: string }).id))) return [];
  return rows.map((row) => (row as { id: string }).id);
}

type NotionBreaker = { circuits: CircuitRegistry | null; key: string } | undefined;

async function verifyAppend(input: { fetch: FetchLike; token: string; page: NotionPage; note: string; operation?: NotionOperation; store?: NotionOperationStore; breaker?: NotionBreaker }): Promise<NotionTurn> {
  let content = "";
  let verified = false;
  const ids = input.operation?.blockIds ?? [];
  let failure: NotionCallFailure | null = null;
  if (ids.length === 1 && /^[A-Za-z0-9-]{1,80}$/.test(ids[0])) {
    for (const id of ids) {
      const result = await callNotion(input.fetch, input.token, `/blocks/${encodeURIComponent(id)}`, { method: "GET" }, input.breaker);
      if (!result.ok) { failure = result; break; }
      const block = result.body as { id?: string; type?: string; archived?: boolean; in_trash?: boolean; parent?: { page_id?: string; block_id?: string } } | null;
      const parentId = block?.parent?.page_id ?? block?.parent?.block_id;
      if (block?.id !== id || block.type !== "paragraph" || block.archived === true || block.in_trash === true || typeof parentId !== "string" || parentId.replaceAll("-", "") !== input.page.id.replaceAll("-", "")) break;
      content += blockText({ results: [result.body] }) + "\n";
    }
    verified = !failure && content.trim() === input.note;
  } else {
    // The approved request writes exactly one paragraph. Extra or missing IDs cannot verify it.
    // Identical old text cannot establish which request created a block.
    return { ...empty("connected", "append", "This operation has no single returned block identity. Inspect the original page; this operation will not be repeated."),
      pages: [input.page], wrote: input.operation?.state === "accepted", operationId: input.operation?.id,
      outcome: input.operation?.state === "accepted" ? "accepted" : "uncertain", recovery: "verify_existing" };
  }
  if (verified && input.store && input.operation) {
    try { await input.store.finish(input.operation.id, "verified"); }
    catch { /* Accepted state still prevents re-dispatch if recording verification is unavailable. */ }
  }
  return { ok: verified, state: "connected", action: "append", needsConfirmation: false, ambiguous: false, pages: [input.page], content,
    error: verified ? "" : failure?.error ?? "Notion accepted or may have accepted this write, but its text was not found during the bounded check. Check the existing operation; do not append it again.",
    wrote: input.operation?.state === "accepted" || input.operation?.state === "verified" || verified,
    verified, ...(verified ? { verifiedBlockId: ids[0] } : {}), operationId: input.operation?.id, outcome: verified ? "verified" : input.operation?.state === "accepted" ? "accepted" : "uncertain",
    recovery: verified ? undefined : "verify_existing", errorCode: failure?.errorCode, httpStatus: failure?.httpStatus };
}

export async function runNotionTurn(input: {
  token: string | undefined;
  disabled: boolean;
  text: string;
  confirmed: boolean;
  pageId: string | null;
  fetch: FetchLike;
  operationId?: string;
  workspaceId?: string;
  operationStore?: NotionOperationStore;
  cursor?: string | null;
  grantGeneration?: string;
  mayDispatch?: () => Promise<boolean>;
  recoverOnly?: boolean;
  breaker?: NotionBreaker;
  ownerId?: string;
}): Promise<NotionTurn> {
  if (input.text.length > 8000) return empty("connected", "none", "Notion commands support up to 8,000 characters. Shorten this request before submitting it.");
  if (!input.token && input.workspaceId) return { ...empty("disconnected", "none", "The selected Notion workspace is unavailable. Reconnect the original workspace."), recovery: "workspace_removed" };
  const connection = notionConnection(input.token, input.disabled);
  if (connection.state !== "connected" || !input.token) return empty(connection.state, "none", connection.detail);
  const breaker = input.breaker ?? defaultNotionBreaker(input.fetch, input.ownerId);
  const intent = parseNotionIntent(input.text);
  if (input.recoverOnly && (intent.action !== "append" || !input.operationId || !input.operationStore || !input.workspaceId || !input.pageId)) {
    return { ...empty("connected", "none", "The existing operation, workspace and exact page are required for this check."), errorCode: "selection_changed" };
  }
  if (intent.action === "unclear") {
    return empty("connected", "unclear", "Say whether to search, read, or append, and name the page. Nothing was called.");
  }
  let existing: NotionOperation | null = null;
  if (intent.action === "append" && input.operationId && input.operationStore) {
    try { existing = await input.operationStore.read(input.operationId); }
    catch { return { ...empty("connected", "append", "Write recovery storage is unavailable. Nothing new was sent."), errorCode: "storage_unavailable", operationId: input.operationId }; }
    if (!existing || existing.workspaceId !== (input.workspaceId ?? "") || (input.pageId && existing.page.id !== input.pageId)) {
      return { ...empty("connected", "append", "The saved operation does not belong to this selected page and workspace. Start a fresh confirmation."), errorCode: "selection_changed" };
    }
    // Query/page selection can normalize between preparation and confirmation, so bind note + exact stored page.
    const expected = createHash("sha256").update(JSON.stringify([input.workspaceId ?? "", intent.note, existing.page.id])).digest("hex");
    if (existing.fingerprint.split(":")[0] !== expected) return { ...empty("connected", "append", "The write text or destination changed. Start a fresh confirmation."), errorCode: "selection_changed" };
    if (["dispatched", "accepted", "verified", "uncertain"].includes(existing.state)) {
      return verifyAppend({ fetch: input.fetch, token: input.token, breaker, page: existing.page, note: intent.note, operation: existing, store: input.operationStore });
    }
    if (input.recoverOnly) return { ...empty("connected", "append", "The saved operation has no dispatch record. Review its approval in the original conversation."), pages: [existing.page], operationId: existing.id, outcome: "not_dispatched" };
  }
  let pages: NotionPage[] = [];
  let nextCursor: string | null = null;
  if (input.pageId && intent.action !== "search") {
    if (!/^[a-zA-Z0-9-]{1,80}$/.test(input.pageId)) return empty("connected", intent.action, "The selected Notion page ID is invalid. Nothing was changed.");
    // Selection is an exact destination. Search ordering and changed page grants
    // must never replace it or make it disappear from the first result page.
    const selected = await callNotion(input.fetch, input.token, `/pages/${encodeURIComponent(input.pageId)}`, { method: "GET" }, breaker);
    if (!selected.ok) return failureTurn(intent.action, selected);
    pages = pagesFromSearch({ results: [selected.body] });
    if (pages[0]?.id !== input.pageId) return { ...empty("connected", intent.action, "The selected Notion page is unavailable in this workspace. Check its shared pages."), recovery: "page_unavailable" };
  } else {
    const found = await callNotion(input.fetch, input.token, "/search", {
      method: "POST",
      body: JSON.stringify({ query: intent.query.slice(0, 200), page_size: 25, ...(input.cursor ? { start_cursor: input.cursor } : {}) }),
    }, breaker);
    if (!found.ok) return failureTurn(intent.action, found);
    pages = pagesFromSearch(found.body);
    const body = found.body as { has_more?: boolean; next_cursor?: unknown } | null;
    nextCursor = body?.has_more && typeof body.next_cursor === "string" ? body.next_cursor : null;
  }
  const picked = input.pageId ? pages.find((page) => page.id === input.pageId) ?? null : pages.length === 1 && !nextCursor && !input.cursor ? pages[0] : null;
  if (intent.action === "search") {
    return { ok: true, state: "connected", action: "search", needsConfirmation: false, ambiguous: false, pages, nextCursor, content: "", error: pages.length ? "" : "Notion returned no matching pages.", wrote: false, verified: false };
  }
  if (!picked) {
    return { ok: false, state: "connected", action: intent.action, needsConfirmation: false, ambiguous: pages.length > 1 || Boolean(nextCursor) || Boolean(input.cursor), pages, nextCursor, content: "", error: pages.length ? "More than one Notion result matches. Pick one. Nothing was changed." : "Notion returned no matching page. Nothing was changed.", wrote: false, verified: false };
  }
  if (intent.action === "read") {
    const blocks = await callNotion(input.fetch, input.token, `/blocks/${picked.id}/children?page_size=20`, { method: "GET" }, breaker);
    if (!blocks.ok) return failureTurn("read", blocks, [picked]);
    // This is a bounded, top-level text preview, not a complete page export.
    const body = blocks.body as { results?: unknown; has_more?: unknown } | null;
    if (!body || !Array.isArray(body.results)) return { ...empty("connected", "read", "Notion returned an unreadable page response. No page contents were verified."), pages: [picked], recovery: "retry_read", errorCode: "unavailable" };
    const fullText = blockText(body);
    const omitted = body.results.some((row: unknown) => !row || typeof row !== "object" || ("has_children" in row && row.has_children === true) || !blockText({ results: [row] }));
    const partial = body.has_more === true || fullText.length > 4000 || omitted;
    return { ok: true, state: "connected", action: "read", needsConfirmation: false, ambiguous: false, pages: [picked], content: fullText.slice(0, 4000), error: partial ? "Partial Notion text preview (up to 20 top-level blocks and 4,000 characters; nested or non-text content may be omitted). Open the original page for the full contents." : "", wrote: false, verified: false };
  }
  const note = intent.note;
  if (!input.operationStore || !input.workspaceId) return { ...empty("connected", "append", "Select a workspace and prepare a durable write approval before appending."), errorCode: "storage_unavailable" };
  const contentFingerprint = createHash("sha256").update(JSON.stringify([input.workspaceId ?? "", note, picked.id])).digest("hex");
  const boundFingerprint = input.grantGeneration ? contentFingerprint + ":" + input.grantGeneration : contentFingerprint;
  if (existing && (existing.fingerprint !== boundFingerprint || existing.state === "rejected")) {
    return { ...empty("connected", "append", "The prior approval is no longer valid. Review a new append in this workspace."), errorCode: "selection_changed" };
  }
  let operation = existing;
  if (input.operationStore && !operation) {
    try {
      operation = await input.operationStore.prepare({ id: randomUUID(), workspaceId: input.workspaceId ?? "", fingerprint: boundFingerprint, page: picked, state: "prepared", blockIds: [] });
    } catch {
      return { ...empty("connected", "append", "Write recovery storage is unavailable. Nothing new was sent."), errorCode: "storage_unavailable" };
    }
  }
  // A production confirmation must refer to the prepared, exact operation; a fresh boolean cannot authorize a different target.
  if (!input.confirmed || (input.operationStore && !existing)) {
    return { ok: false, state: "connected", action: "append", needsConfirmation: true, ambiguous: false, pages: [picked], content: "", error: `Append to “${picked.title}” only after you confirm. Nothing was written.`, wrote: false, verified: false,
      operationId: operation?.id, recovery: "confirm", outcome: "not_dispatched" };
  }
  if (input.operationStore && operation) {
    let claimed = false;
    try { claimed = await input.operationStore.claim(operation.id, boundFingerprint); }
    catch { return { ...empty("connected", "append", "Write recovery storage is unavailable. Nothing new was sent."), errorCode: "storage_unavailable", operationId: operation.id }; }
    if (!claimed) {
      const current = await input.operationStore.read(operation.id);
      return verifyAppend({ fetch: input.fetch, token: input.token, breaker, page: picked, note, operation: current ?? { ...operation, state: "uncertain" }, store: input.operationStore });
    }
  }
  if (input.mayDispatch && !await input.mayDispatch()) {
    if (operation) await input.operationStore.finish(operation.id, "rejected");
    return { ...empty("connected", "append", "The connection changed or execution stopped before dispatch. Review the operation again."), errorCode: "selection_changed" };
  }
  // Keep one paragraph identity for readback even when Notion requires multiple rich-text spans.
  const spans = note.match(/[\s\S]{1,1000}/gu) ?? [];
  const wrote = await callNotion(input.fetch, input.token, `/blocks/${picked.id}/children`, {
    method: "PATCH",
    body: JSON.stringify({ children: [{ object: "block", type: "paragraph", paragraph: { rich_text: spans.map((content) => ({ type: "text", text: { content } })) } }] }),
  }, breaker);
  if (!wrote.ok) {
    if (operation && input.operationStore) await input.operationStore.finish(operation.id, wrote.uncertain ? "uncertain" : "rejected").catch(() => undefined);
    return { ...failureTurn("append", wrote, [picked]), operationId: operation?.id };
  }
  const accepted: NotionOperation = { id: operation?.id ?? "", workspaceId: input.workspaceId ?? "", fingerprint: boundFingerprint, page: picked, state: "accepted", blockIds: returnedBlockIds(wrote.body) };
  if (operation && input.operationStore) {
    try { await input.operationStore.finish(operation.id, "accepted", accepted.blockIds); }
    catch {
      return { ...empty("connected", "append", "Notion accepted the write, but its receipt could not be saved. Check this existing operation; do not append it again."), pages: [picked], wrote: true, operationId: operation.id, outcome: "accepted", recovery: "verify_existing", errorCode: "storage_unavailable" };
    }
  }
  return verifyAppend({ fetch: input.fetch, token: input.token, breaker, page: picked, note, operation: accepted, store: input.operationStore });
}
