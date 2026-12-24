import type { ProviderRuntimeSnapshot } from "./provider-brain-persistence.ts";
import { readCappedBody } from "./mcp/http-body.ts";

export const MAX_DESKTOP_VAULT_RESPONSE_BYTES = 1_000_000;

export interface NativeProviderVaultBridge {
  postMessage(message: {
    operation: "read" | "write" | "remove";
    providerId: string;
    plaintextBase64?: string;
  }): Promise<{ ok: true; plaintextBase64?: string }>;
}

type WebKitBridgeWindow = Window & {
  webkit?: { messageHandlers?: { providerVault?: { postMessage(message: unknown): Promise<unknown> } } };
};

function encodeBase64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function decodeBase64(value: string): string {
  const binary = atob(value);
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function assertNativeVaultTimeout(timeoutMs: number): void {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 10 || timeoutMs > 60_000) throw new Error("Invalid native provider vault timeout");
}

async function awaitNativeVaultReply<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("Native provider vault operation timed out; write outcome may be unknown.")), timeoutMs);
  });
  try { return await Promise.race([work, deadline]); }
  finally { clearTimeout(timer!); }
}

export class WKWebViewProviderVaultBridge implements NativeProviderVaultBridge {
  #handler: { postMessage(message: unknown): Promise<unknown> };
  #timeoutMs: number;
  constructor(handler?: { postMessage(message: unknown): Promise<unknown> }, timeoutMs = 15_000) {
    const nativeHandler = handler ?? (typeof window !== "undefined" ? (window as WebKitBridgeWindow).webkit?.messageHandlers?.providerVault : undefined);
    if (!nativeHandler || typeof nativeHandler.postMessage !== "function") throw new Error("Native iOS provider vault is unavailable; refusing insecure browser storage fallback.");
    assertNativeVaultTimeout(timeoutMs);
    this.#handler = nativeHandler;
    this.#timeoutMs = timeoutMs;
  }
  async postMessage(message: { operation: "read" | "write" | "remove"; providerId: string; plaintextBase64?: string }): Promise<{ ok: true; plaintextBase64?: string }> {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(message.providerId)) throw new Error("Invalid provider id");
    const result = await awaitNativeVaultReply(this.#handler.postMessage(message), this.#timeoutMs) as { ok?: unknown; plaintextBase64?: unknown };
    if (!result || result.ok !== true || (result.plaintextBase64 !== undefined && typeof result.plaintextBase64 !== "string")) throw new Error("Native provider vault returned an invalid response");
    return result as { ok: true; plaintextBase64?: string };
  }
  async write(providerId: string, json: string): Promise<void> {
    await this.postMessage({ operation: "write", providerId, plaintextBase64: encodeBase64(json) });
  }
  async read(providerId: string): Promise<string> {
    const result = await this.postMessage({ operation: "read", providerId });
    if (!result.plaintextBase64) throw new Error("Native provider vault returned no payload");
    return decodeBase64(result.plaintextBase64);
  }
  async remove(providerId: string): Promise<void> {
    await this.postMessage({ operation: "remove", providerId });
  }
}


export interface AndroidProviderVaultJavascriptInterface {
  postMessage(message: string): void;
  onmessage?: ((event: { data: string }) => void) | null;
  addEventListener?(type: "message", listener: (event: { data: string }) => void): void;
}

type AndroidVaultWindow = Window & {
  MindOSProviderVault?: AndroidProviderVaultJavascriptInterface;
};

export class AndroidWebViewProviderVaultBridge {
  #native: AndroidProviderVaultJavascriptInterface;
  #timeoutMs: number;
  #pending = new Map<string, { resolve(value: { ok: true; plaintextBase64?: string }): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();

  constructor(native?: AndroidProviderVaultJavascriptInterface, target?: AndroidVaultWindow, timeoutMs = 15_000) {
    const browserTarget = target ?? (typeof window !== "undefined" ? window as AndroidVaultWindow : undefined);
    const bridge = native ?? browserTarget?.MindOSProviderVault;
    if (!bridge) throw new Error("Native Android provider vault is unavailable; refusing insecure browser storage fallback.");
    assertNativeVaultTimeout(timeoutMs);
    this.#native = bridge;
    this.#timeoutMs = timeoutMs;
    const receive = (event: { data: string }) => {
      let parsed: { callbackId?: string; result?: { ok?: boolean; plaintextBase64?: string } | null; error?: string | null };
      try { parsed = JSON.parse(event.data) as typeof parsed; } catch { return; }
      if (!parsed.callbackId) return;
      const pending = this.#pending.get(parsed.callbackId);
      if (!pending) return;
      this.#pending.delete(parsed.callbackId);
      clearTimeout(pending.timer);
      if (parsed.error) pending.reject(new Error(parsed.error));
      else if (parsed.result?.ok === true) pending.resolve(parsed.result as { ok: true; plaintextBase64?: string });
      else pending.reject(new Error("Native Android provider vault returned an invalid response"));
    };
    if (bridge.addEventListener) bridge.addEventListener("message", receive);
    else {
      const previous = bridge.onmessage;
      bridge.onmessage = event => { previous?.(event); receive(event); };
    }
  }

  #call(operation: "read" | "write" | "remove", providerId: string, plaintextBase64?: string): Promise<{ ok: true; plaintextBase64?: string }> {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(providerId)) return Promise.reject(new Error("Invalid provider id"));
    const callbackId = crypto.randomUUID().replaceAll("-", "");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = this.#pending.get(callbackId);
        if (!pending) return;
        this.#pending.delete(callbackId);
        reject(new Error("Native provider vault operation timed out; write outcome may be unknown."));
      }, this.#timeoutMs);
      this.#pending.set(callbackId, { resolve, reject, timer });
      try { this.#native.postMessage(JSON.stringify({ callbackId, operation, providerId, ...(plaintextBase64 ? { plaintextBase64 } : {}) })); }
      catch (error) {
        clearTimeout(timer);
        this.#pending.delete(callbackId);
        reject(error instanceof Error ? error : new Error("Native Android provider vault request failed"));
      }
    });
  }

  async write(providerId: string, json: string): Promise<void> {
    await this.#call("write", providerId, encodeBase64(json));
  }
  async read(providerId: string): Promise<string> {
    const result = await this.#call("read", providerId);
    if (!result.plaintextBase64) throw new Error("Native Android provider vault returned no payload");
    return decodeBase64(result.plaintextBase64);
  }
  async remove(providerId: string): Promise<void> {
    await this.#call("remove", providerId);
  }
}


export interface ProviderBrainNativeVaultStore {
  read(providerId: string): Promise<string>;
  write(providerId: string, json: string): Promise<void>;
  remove(providerId: string): Promise<void>;
}

/** Stores complete runtime snapshots without exporting the native OS key into JavaScript. */
export class NativeProviderRuntimeStore {
  #bridge: ProviderBrainNativeVaultStore;
  #ownerId: string;
  #providerId = "";
  #loaded = false;

  constructor(bridge: ProviderBrainNativeVaultStore, ownerId: string) {
    if (!ownerId.trim()) throw new Error("An authenticated owner is required for the native provider vault.");
    this.#bridge = bridge;
    this.#ownerId = ownerId;
  }

  async providerId(): Promise<string> {
    if (this.#providerId) return this.#providerId;
    if (!globalThis.crypto?.subtle) throw new Error("Secure owner-scoped vault identifiers require WebCrypto.");
    const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(this.#ownerId));
    const ownerTag = Array.from(new Uint8Array(digest).slice(0, 12), byte => byte.toString(16).padStart(2, "0")).join("");
    this.#providerId = "owner-" + ownerTag + "-runtime";
    return this.#providerId;
  }

  async save(snapshot: ProviderRuntimeSnapshot): Promise<void> {
    if (!this.#loaded) throw new Error("Load or restore the native runtime snapshot before saving; refusing to overwrite unknown state.");
    if (snapshot.ownerId !== this.#ownerId || snapshot.schemaVersion !== 1) throw new Error("Native runtime snapshot owner or schema mismatch.");
    const json = JSON.stringify(snapshot);
    if (new TextEncoder().encode(json).byteLength > 10 * 1024 * 1024) throw new Error("Native provider runtime snapshot exceeds the 10 MiB limit.");
    await this.#bridge.write(await this.providerId(), json);
  }

  async load(): Promise<ProviderRuntimeSnapshot | null> {
    let json: string;
    try { json = await this.#bridge.read(await this.providerId()); }
    catch (error) {
      const message = error instanceof Error ? error.message.toLowerCase() : "";
      if (message.includes("does not exist")) { this.#loaded = true; return null; }
      throw error;
    }
    if (new TextEncoder().encode(json).byteLength > 10 * 1024 * 1024) throw new Error("Native provider runtime snapshot exceeds the 10 MiB limit; it was preserved.");
    let snapshot: unknown;
    try { snapshot = JSON.parse(json); }
    catch { throw new Error("Native provider runtime snapshot is corrupt; it was preserved."); }
    if (!snapshot || typeof snapshot !== "object") throw new Error("Native provider runtime snapshot is invalid; it was preserved.");
    const value = snapshot as Partial<ProviderRuntimeSnapshot>;
    if (
      value.schemaVersion !== 1 || value.ownerId !== this.#ownerId ||
      typeof value.capturedAt !== "string" || !Number.isFinite(Date.parse(value.capturedAt)) ||
      !Array.isArray(value.schedules) || !Array.isArray(value.queuedTasks) ||
      !Array.isArray(value.deadLetters) || !Array.isArray(value.pendingApprovals) ||
      typeof value.auditArchiveBase64 !== "string" || typeof value.killSwitchActive !== "boolean" ||
      !Number.isSafeInteger(value.lastTransportSequence) || (value.lastTransportSequence ?? -1) < 0 ||
      !Array.isArray(value.idempotencyKeys) || !Array.isArray(value.idempotencyResults) ||
      !Array.isArray(value.provisionalReviews) ||
      (value.verifierTransition !== undefined && (!value.verifierTransition || typeof value.verifierTransition !== "object" || !Array.isArray(value.verifierTransition.disagreements))) ||
      (value.costCircuit !== undefined && (!value.costCircuit || typeof value.costCircuit !== "object" || !Array.isArray(value.costCircuit.reserved)))
    ) throw new Error("Native provider runtime snapshot failed validation; it was preserved.");
    this.#loaded = true;
    return value as ProviderRuntimeSnapshot;
  }

  async remove(): Promise<void> { await this.#bridge.remove(await this.providerId()); this.#loaded = true; }
}

export async function initializeOrUnlockProviderBrainVault(
  bridge: ProviderBrainNativeVaultStore,
  ownerId: string,
  now: () => number = Date.now,
): Promise<{ providerId: string; created: boolean }> {
  const store = new NativeProviderRuntimeStore(bridge, ownerId);
  const existing = await store.load();
  const providerId = await store.providerId();
  if (existing) return { providerId, created: false };
  const timestamp = now();
  if (!Number.isFinite(timestamp)) throw new Error("Invalid native vault initialization timestamp");
  await store.save({
    schemaVersion: 1,
    ownerId,
    capturedAt: new Date(timestamp).toISOString(),
    schedules: [],
    queuedTasks: [],
    deadLetters: [],
    pendingApprovals: [],
    auditArchiveBase64: "",
    killSwitchActive: false,
    lastTransportSequence: 0,
    idempotencyKeys: [],
    idempotencyResults: [],
    provisionalReviews: [],
    verifierTransition: { startedAt: null, samples: 0, agreements: 0, disagreements: [] },
  });
  return { providerId, created: true };
}

export class DesktopApiProviderVaultBridge implements ProviderBrainNativeVaultStore {
  #ownerId: string;
  #fetch: typeof fetch;
  #token: string | undefined;
  #timeoutMs: number;
  constructor(ownerId: string, token?: string, fetchImpl: typeof fetch = fetch, timeoutMs = 15_000) {
    if (!ownerId.trim()) throw new Error("An authenticated owner is required for the desktop provider vault.");
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 10 || timeoutMs > 60_000) throw new Error("Invalid desktop provider vault timeout");
    this.#ownerId = ownerId;
    this.#fetch = fetchImpl;
    this.#token = token;
    this.#timeoutMs = timeoutMs;
  }
  async #request(operation: "read" | "write" | "remove", payload?: string): Promise<string | undefined> {
    const requestSignal = AbortSignal.timeout(this.#timeoutMs);
    const response = await this.#fetch("/api/mind/provider-brain-vault", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "content-type": "application/json", ...(this.#token ? { authorization: `Bearer ${this.#token}` } : {}) },
      body: JSON.stringify({ operation, payload, expectedOwnerId: this.#ownerId }),
      signal: requestSignal,
    });
    const capped = await readCappedBody(response, MAX_DESKTOP_VAULT_RESPONSE_BYTES, { signal: requestSignal });
    if (!capped.ok) throw new Error("Desktop native provider vault response exceeded the size limit.");
    const result = JSON.parse(capped.text) as { ok?: unknown; payload?: unknown; error?: unknown };
    if (!response.ok || result.ok !== true) throw new Error(typeof result.error === "string" ? result.error : "Desktop native provider vault operation failed.");
    if (operation === "read" && typeof result.payload !== "string") throw new Error("Desktop native provider vault returned no payload.");
    return typeof result.payload === "string" ? result.payload : undefined;
  }
  async write(_providerId: string, json: string): Promise<void> { await this.#request("write", json); }
  async read(_providerId: string): Promise<string> { return (await this.#request("read"))!; }
  async remove(_providerId: string): Promise<void> { await this.#request("remove"); }
}
