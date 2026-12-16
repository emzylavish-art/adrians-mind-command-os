import { createHash } from "node:crypto";
import type { StoredConnection } from "./connectors/store.ts";
import type { ExternalFleetOutcome, ExternalFleetRequest } from "./fleet-external.ts";
import type { CircuitRegistry } from "./integration-resilience.ts";

export type FleetAdapterDeps = {
  fetch: typeof fetch;
  connection: (owner: string, accountId?: string) => Promise<StoredConnection | null>;
  accessToken?: (owner: string, accountId: string) => Promise<{ ok: true; token: string } | { ok: false; error: string }>;
  decrypt: (ciphertext: string) => string | null;
  env: Record<string, string | undefined>;
  circuits?: CircuitRegistry;
  signal?: AbortSignal;
};

async function boundedJson(response: Response): Promise<Record<string, unknown>> {
  const maxBytes = 500_000;
  const reader = response.body?.getReader();
  const declared = Number(response.headers?.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    if (reader) void reader.cancel().catch(() => undefined);
    throw new Error("Response exceeds supported size.");
  }
  let text: string;
  if (!reader) {
    text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) throw new Error("Response exceeds supported size.");
  } else {
    const decoder = new TextDecoder();
    const chunks: string[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          void reader.cancel().catch(() => undefined);
          throw new Error("Response exceeds supported size.");
        }
        chunks.push(decoder.decode(value, { stream: true }));
      }
      chunks.push(decoder.decode());
      text = chunks.join("");
    } finally { reader.releaseLock(); }
  }
  const data: unknown = JSON.parse(text);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Unreadable response.");
  return data as Record<string, unknown>;
}

function settleUnreadableBody(circuits: CircuitRegistry | undefined, key: string, caught: unknown, signal?: AbortSignal) {
  if (!circuits) return;
  const timedOut = (caught instanceof Error && caught.name === "TimeoutError") ||
    (signal?.aborted === true && signal.reason instanceof Error && signal.reason.name === "TimeoutError");
  if (timedOut) circuits.failure(key, { status: null });
  else circuits.success(key);
}

/** Fixed Gmail origin, no redirects, account identity and scope checks before an operation. */
export async function executeFleetGmail(owner: string, request: ExternalFleetRequest, deps: FleetAdapterDeps): Promise<ExternalFleetOutcome> {
  const account = request.accountId ?? request.input?.accountId;
  const connection = await deps.connection(owner, typeof account === "string" ? account : undefined);
  if (!connection || connection.ownerId !== owner || connection.connector !== "gmail") return { ok: false, error: "Connect the selected Gmail account before running this step.", outcome: "not_sent" };
  if (!account || connection.accountLabel?.toLowerCase() !== account.toLowerCase() || !request.input?.connectionVersion || request.input.connectionVersion !== connection.connectedAt) return { ok: false, error: "The selected Gmail account or its grant changed. Review the current account and create a fresh authorization.", outcome: "not_sent" };
  const scopes = new Set((connection.scopes ?? "").split(/\s+/));
  const scope = request.action === "gmail_send" ? "https://www.googleapis.com/auth/gmail.send" : "https://www.googleapis.com/auth/gmail.readonly";
  if (!scopes.has(scope) && !scopes.has("https://mail.google.com/") && !scopes.has("https://www.googleapis.com/auth/gmail.modify")) return { ok: false, error: "The Gmail grant is missing this operation's permission. Reconnect with the required scope, then review again.", outcome: "not_sent" };
  // A Gmail API that keeps failing is paused per owner until its cooldown;
  // nothing is read or sent while it is open.
  const circuits = deps.circuits;
  const circuitKey = "owner:" + owner + ":gmail:" + (request.action === "gmail_send" ? "send" : "read");
  if (circuits) {
    const admitted = circuits.admit(circuitKey);
    if (!admitted.allowed) return { ok: false, error: "Gmail is paused after repeated upstream failures. Nothing was read or sent. Try again explicitly after " + String(admitted.retryAt ?? "the cooldown") + ".", outcome: "not_sent" };
  }
  let refreshed: Awaited<ReturnType<NonNullable<FleetAdapterDeps["accessToken"]>>> | null = null;
  if (deps.accessToken) {
    try { refreshed = await deps.accessToken(owner, account); }
    catch {
      // A local token-refresh/storage throw never reached Gmail: release the
      // admitted lease and report a local credential failure instead of rejecting.
      circuits?.success(circuitKey);
      return { ok: false, error: "The Gmail credential could not be refreshed locally. Nothing was read or sent.", outcome: "not_sent" };
    }
  }
  const token = refreshed ? (refreshed.ok ? refreshed.token : null) : deps.decrypt(connection.accessTokenEnc);
  if (!token) {
    // Nothing was sent: a local credential guard releases the admitted lease.
    circuits?.success(circuitKey);
    return { ok: false, error: refreshed && !refreshed.ok ? refreshed.error : "The Gmail credential cannot be read. Reconnect this account.", outcome: "not_sent" };
  }
  const headers = { authorization: `Bearer ${token}`, accept: "application/json", "content-type": "application/json" };
  const responseSignals = new WeakMap<Response, AbortSignal>();
  const get = async (path: string) => {
    const signal = deps.signal ? AbortSignal.any([deps.signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000);
    const response = await deps.fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, { headers, redirect: "error", signal });
    responseSignals.set(response, signal);
    return response;
  };
  let profile: Record<string, unknown>;
  try {
    const profileResponse = await get("profile");
    if (!profileResponse.ok) {
      if (profileResponse.status === 429 || profileResponse.status >= 500 || profileResponse.status === 408) circuits?.failure(circuitKey, { status: profileResponse.status, retryAfterHeader: profileResponse.status === 429 ? profileResponse.headers?.get("retry-after") ?? null : null });
      // A non-retryable refusal still means Gmail answered: release any trial lease.
      else circuits?.success(circuitKey);
      return { ok: false, error: "Gmail could not verify this account. Check its connection and permissions; nothing was sent.", outcome: "not_sent" };
    }
    try {
      profile = await boundedJson(profileResponse);
    } catch (caught) {
      // A body deadline is an outage; other 2xx body defects remain answered.
      settleUnreadableBody(circuits, circuitKey, caught, responseSignals.get(profileResponse));
      return { ok: false, error: "Gmail returned an unreadable profile response. Nothing was read or sent.", outcome: "not_sent" };
    }
  } catch { circuits?.failure(circuitKey, { status: null }); return { ok: false, error: "Gmail account verification was unavailable. No operation was dispatched.", outcome: "not_sent" }; }
  if (typeof profile.emailAddress !== "string" || profile.emailAddress.toLowerCase() !== account.toLowerCase()) {
    circuits?.success(circuitKey);
    return { ok: false, error: "Gmail returned a different account. Nothing was read or sent.", outcome: "not_sent" };
  }
  if (request.action === "gmail_read") {
    try {
      const response = await get(`messages?maxResults=10&q=${encodeURIComponent(request.goal)}`);
      if (!response.ok) {
        if (response.status === 429 || response.status >= 500 || response.status === 408) circuits?.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") ?? null : null });
        else circuits?.success(circuitKey);
        return { ok: false, error: `Gmail rejected the read (HTTP ${response.status}). Check this account's permissions.`, outcome: "rejected" };
      }
      let listing: Record<string, unknown>;
      try {
        listing = await boundedJson(response);
      } catch (caught) {
        settleUnreadableBody(circuits, circuitKey, caught, responseSignals.get(response));
        return { ok: false, error: "Gmail returned an unreadable read response. The read was incomplete; no complete mailbox result was reported.", outcome: "rejected" };
      }
      const rows = Array.isArray(listing.messages) ? listing.messages.slice(0, 10) : [];
      const excerpts: string[] = [];
      for (const item of rows) {
        const id = item && typeof item === "object" && "id" in item && typeof item.id === "string" ? item.id : "";
        if (!/^[a-zA-Z0-9_-]{1,200}$/.test(id)) continue;
        const detail = await get(`messages/${encodeURIComponent(id)}?format=full`);
        if (!detail.ok) {
          if (detail.status === 429 || detail.status >= 500 || detail.status === 408) {
            circuits?.failure(circuitKey, { status: detail.status, retryAfterHeader: detail.status === 429 ? detail.headers?.get("retry-after") ?? null : null });
          } else {
            // A non-retryable refusal still proves Gmail answered; release a trial.
            circuits?.success(circuitKey);
          }
          return { ok: false, error: "Gmail message access changed during retrieval. The read was incomplete; no complete mailbox result was reported.", outcome: "rejected" };
        }
        let message: Record<string, unknown>;
        try { message = await boundedJson(detail); } catch (caught) {
          settleUnreadableBody(circuits, circuitKey, caught, responseSignals.get(detail));
          return { ok: false, error: "Gmail returned an unreadable message body. The read was incomplete; no complete mailbox result was reported.", outcome: "rejected" };
        }
        excerpts.push(`${id}: ${typeof message.snippet === "string" ? message.snippet.slice(0, 2000) : "No text preview returned."}`);
      }
      circuits?.success(circuitKey);
      return { ok: true, accountId: account, operationId: `gmail-read:${request.runId}:${request.stepId}`, text: excerpts.length ? `Gmail ${account}: ${excerpts.length} message previews for ${JSON.stringify(request.goal)}. These are excerpts, not complete messages.\n${excerpts.join("\n")}${listing.nextPageToken ? "\nMore results are available; this read was limited to ten messages." : ""}` : `Gmail ${account}: no matching messages for ${JSON.stringify(request.goal)}.` };
    } catch { circuits?.failure(circuitKey, { status: null }); return { ok: false, error: "The Gmail read did not finish. No complete result was recorded.", outcome: "unknown" }; }
  }
  const recipients = request.input?.recipients ?? [];
  const subject = request.input?.subject ?? "";
  const body = request.input?.body ?? "";
  if (!recipients.length || recipients.length > 50 || recipients.some(email => !/^[^\s@<>;,]+@[^\s@<>;,]+\.[^\s@<>;,]+$/.test(email)) || /[\r\n]/.test(subject) || !body.trim() || body.length > 8000 || subject.length > 1000) {
    // A local input guard: nothing was sent, so release the admitted lease.
    circuits?.success(circuitKey);
    return { ok: false, error: "The reviewed Gmail recipients, subject or message are invalid. Nothing was sent.", outcome: "not_sent" };
  }
  const messageId = createHash("sha256").update(`${owner}:${request.runId}:${request.stepId}`).digest("hex");
  const mime = [`From: ${account}`, `To: ${recipients.join(", ")}`, `Subject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`, `Message-ID: <${messageId}@adrians-mind.invalid>`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", Buffer.from(body).toString("base64")].join("\r\n");
  try {
    const sendSignal = deps.signal ? AbortSignal.any([deps.signal, AbortSignal.timeout(25_000)]) : AbortSignal.timeout(25_000);
    const response = await deps.fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", { method: "POST", headers, redirect: "error", signal: sendSignal, body: JSON.stringify({ raw: Buffer.from(mime).toString("base64url") }) });
    responseSignals.set(response, sendSignal);
    if (!response.ok) {
      // A 429 means nothing was accepted, so it counts; a 5xx after send has an
      // unknown outcome and must not be treated as proof the endpoint is down.
      if (response.status === 429) circuits?.failure(circuitKey, { status: response.status, retryAfterHeader: response.headers?.get("retry-after") ?? null });
      else if (response.status < 500) circuits?.success(circuitKey);
      return { ok: false, error: response.status >= 500 ? "Gmail returned a server error after send. The outcome is unknown; check Sent before any replacement." : `Gmail rejected the send (HTTP ${response.status}). Nothing was reported as sent.`, outcome: response.status >= 500 ? "unknown" : "rejected" };
    }
    let receipt: Record<string, unknown>;
    try {
      receipt = await boundedJson(response);
    } catch (caught) {
      settleUnreadableBody(circuits, circuitKey, caught, responseSignals.get(response));
      return { ok: false, error: "Gmail accepted the message but returned an unreadable receipt. The send outcome is unknown; check Sent before any replacement.", outcome: "unknown" };
    }
    if (typeof receipt.id !== "string" || !receipt.id) {
      circuits?.success(circuitKey);
      return { ok: false, error: "Gmail did not return a message ID. The send outcome is unknown; check Sent before any replacement.", outcome: "unknown" };
    }
    circuits?.success(circuitKey);
    return { ok: true, accountId: account, operationId: receipt.id, text: `Gmail accepted message ${receipt.id} from ${account} to ${recipients.join(", ")}. This confirms provider acceptance, not recipient delivery.` };
  } catch {
    // The send was already attempted: a lost response says nothing about whether
    // the endpoint is down, so release the admitted lease instead of leaving it held.
    circuits?.success(circuitKey);
    return { ok: false, error: "The Gmail send lost its response. Its outcome is unknown; check Sent before any replacement. This operation will not be replayed automatically.", outcome: "unknown" };
  }
}
