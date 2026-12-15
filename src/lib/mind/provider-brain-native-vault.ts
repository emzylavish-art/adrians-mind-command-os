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

export class WKWebViewProviderVaultBridge implements NativeProviderVaultBridge {
  #handler: { postMessage(message: unknown): Promise<unknown> };
  constructor(handler?: { postMessage(message: unknown): Promise<unknown> }) {
    const nativeHandler = handler ?? (typeof window !== "undefined" ? (window as WebKitBridgeWindow).webkit?.messageHandlers?.providerVault : undefined);
    if (!nativeHandler) throw new Error("Native iOS provider vault is unavailable; refusing insecure browser storage fallback.");
    this.#handler = nativeHandler;
  }
  async postMessage(message: { operation: "read" | "write" | "remove"; providerId: string; plaintextBase64?: string }): Promise<{ ok: true; plaintextBase64?: string }> {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(message.providerId)) throw new Error("Invalid provider id");
    const result = await this.#handler.postMessage(message) as { ok?: unknown; plaintextBase64?: unknown };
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
  #pending = new Map<string, { resolve(value: { ok: true; plaintextBase64?: string }): void; reject(error: Error): void }>();

  constructor(native?: AndroidProviderVaultJavascriptInterface, target?: AndroidVaultWindow) {
    const browserTarget = target ?? (typeof window !== "undefined" ? window as AndroidVaultWindow : undefined);
    const bridge = native ?? browserTarget?.MindOSProviderVault;
    if (!bridge) throw new Error("Native Android provider vault is unavailable; refusing insecure browser storage fallback.");
    this.#native = bridge;
    const receive = (event: { data: string }) => {
      let parsed: { callbackId?: string; result?: { ok?: boolean; plaintextBase64?: string } | null; error?: string | null };
      try { parsed = JSON.parse(event.data) as typeof parsed; } catch { return; }
      if (!parsed.callbackId) return;
      const pending = this.#pending.get(parsed.callbackId);
      if (!pending) return;
      this.#pending.delete(parsed.callbackId);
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
      this.#pending.set(callbackId, { resolve, reject });
      this.#native.postMessage(JSON.stringify({ callbackId, operation, providerId, ...(plaintextBase64 ? { plaintextBase64 } : {}) }));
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

export async function initializeOrUnlockProviderBrainVault(
  store: ProviderBrainNativeVaultStore,
  ownerId: string,
  now: () => number = Date.now,
): Promise<{ providerId: string; created: boolean }> {
  if (!ownerId.trim()) throw new Error("An authenticated owner is required for the native provider vault.");
  if (!globalThis.crypto?.subtle) throw new Error("Secure owner-scoped vault identifiers require WebCrypto.");
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(ownerId));
  const ownerTag = Array.from(new Uint8Array(digest).slice(0, 12), byte => byte.toString(16).padStart(2, "0")).join("");
  const providerId = `owner-${ownerTag}-runtime`;
  try {
    const existing = JSON.parse(await store.read(providerId)) as { schemaVersion?: unknown; purpose?: unknown };
    if (existing.schemaVersion !== 1 || existing.purpose !== "provider-brain-runtime") {
      throw new Error("An existing provider vault has an unsupported payload. It was preserved without modification.");
    }
    return { providerId, created: false };
  } catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : "";
    if (!message.includes("does not exist")) throw error;
  }
  await store.write(providerId, JSON.stringify({
    schemaVersion: 1,
    purpose: "provider-brain-runtime",
    createdAt: new Date(now()).toISOString(),
  }));
  return { providerId, created: true };
}


export class DesktopApiProviderVaultBridge implements ProviderBrainNativeVaultStore {
  #ownerId: string;
  #fetch: typeof fetch;
  #token: string | undefined;
  constructor(ownerId: string, token?: string, fetchImpl: typeof fetch = fetch) {
    if (!ownerId.trim()) throw new Error("An authenticated owner is required for the desktop provider vault.");
    this.#ownerId = ownerId;
    this.#fetch = fetchImpl;
    this.#token = token;
  }
  async #request(operation: "read" | "write" | "remove", payload?: string): Promise<string | undefined> {
    const response = await this.#fetch("/api/mind/provider-brain-vault", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "content-type": "application/json", ...(this.#token ? { authorization: `Bearer ${this.#token}` } : {}) },
      body: JSON.stringify({ operation, payload, expectedOwnerId: this.#ownerId }),
    });
    const result = await response.json() as { ok?: unknown; payload?: unknown; error?: unknown };
    if (!response.ok || result.ok !== true) throw new Error(typeof result.error === "string" ? result.error : "Desktop native provider vault operation failed.");
    if (operation === "read" && typeof result.payload !== "string") throw new Error("Desktop native provider vault returned no payload.");
    return typeof result.payload === "string" ? result.payload : undefined;
  }
  async write(_providerId: string, json: string): Promise<void> { await this.#request("write", json); }
  async read(_providerId: string): Promise<string> { return (await this.#request("read"))!; }
  async remove(_providerId: string): Promise<void> { await this.#request("remove"); }
}
