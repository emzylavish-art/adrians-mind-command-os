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
  write(providerId: string, plaintextBase64: string, callbackId: string): void;
  read(providerId: string, callbackId: string): void;
  remove(providerId: string, callbackId: string): void;
}

type AndroidVaultWindow = Window & {
  MindOSProviderVault?: AndroidProviderVaultJavascriptInterface;
  __mindOSNativeVaultComplete?: (response: string) => void;
};

export class AndroidWebViewProviderVaultBridge {
  #native: AndroidProviderVaultJavascriptInterface;
  #target: AndroidVaultWindow;
  #pending = new Map<string, { resolve(value: { ok: true; plaintextBase64?: string }): void; reject(error: Error): void }>();
  #previous?: (response: string) => void;

  constructor(native?: AndroidProviderVaultJavascriptInterface, target?: AndroidVaultWindow) {
    const browserTarget = target ?? (typeof window !== "undefined" ? window as AndroidVaultWindow : undefined);
    const bridge = native ?? browserTarget?.MindOSProviderVault;
    if (!browserTarget || !bridge) throw new Error("Native Android provider vault is unavailable; refusing insecure browser storage fallback.");
    this.#target = browserTarget;
    this.#native = bridge;
    this.#previous = browserTarget.__mindOSNativeVaultComplete;
    browserTarget.__mindOSNativeVaultComplete = response => {
      this.#previous?.(response);
      let parsed: { callbackId?: string; result?: { ok?: boolean; plaintextBase64?: string } | null; error?: string | null };
      try { parsed = JSON.parse(response) as typeof parsed; } catch { return; }
      if (!parsed.callbackId) return;
      const pending = this.#pending.get(parsed.callbackId);
      if (!pending) return;
      this.#pending.delete(parsed.callbackId);
      if (parsed.error) pending.reject(new Error(parsed.error));
      else if (parsed.result?.ok === true) pending.resolve(parsed.result as { ok: true; plaintextBase64?: string });
      else pending.reject(new Error("Native Android provider vault returned an invalid response"));
    };
  }

  #call(operation: "read" | "write" | "remove", providerId: string, plaintextBase64?: string): Promise<{ ok: true; plaintextBase64?: string }> {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(providerId)) return Promise.reject(new Error("Invalid provider id"));
    const callbackId = crypto.randomUUID().replaceAll("-", "");
    return new Promise((resolve, reject) => {
      this.#pending.set(callbackId, { resolve, reject });
      if (operation === "write") this.#native.write(providerId, plaintextBase64 ?? "", callbackId);
      else if (operation === "read") this.#native.read(providerId, callbackId);
      else this.#native.remove(providerId, callbackId);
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
