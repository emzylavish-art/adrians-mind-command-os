import assert from "node:assert/strict";
import test from "node:test";
import { MAX_DESKTOP_VAULT_RESPONSE_BYTES, WKWebViewProviderVaultBridge } from "./provider-brain-native-vault.ts";

test("native bridge round-trips provider vault data without exposing key material", async () => {
  const files = new Map<string, string>();
  const bridge = new WKWebViewProviderVaultBridge({
    postMessage: async (message: unknown) => {
      const request = message as { operation: string; providerId: string; plaintextBase64?: string };
      if (request.operation === "write") files.set(request.providerId, request.plaintextBase64!);
      if (request.operation === "remove") files.delete(request.providerId);
      return { ok: true, ...(request.operation === "read" ? { plaintextBase64: files.get(request.providerId) } : {}) };
    },
  });
  const payload = JSON.stringify({ providerId: "openai", secret: "fixture-only" });
  await bridge.write("openai", payload);
  assert.equal(await bridge.read("openai"), payload);
  await bridge.remove("openai");
  await assert.rejects(bridge.read("openai"));
});

test("desktop API vault bridge bounds fetch and response-body wait with a deadline signal", async () => {
  const { DesktopApiProviderVaultBridge } = await import("./provider-brain-native-vault.ts");
  let signal: AbortSignal | undefined;
  const bridge = new DesktopApiProviderVaultBridge("owner", undefined, async (_url, init = {}) => {
    signal = init.signal as AbortSignal;
    if (!signal) throw new Error("deadline signal missing");
    return new Promise<Response>((_resolve, reject) => signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }));
  }, 15);
  const keepAlive = setTimeout(() => undefined, 100);
  try {
    await assert.rejects(bridge.read("openai"), (error: unknown) => error instanceof Error && error.name === "TimeoutError");
    assert.ok(signal?.aborted, "the timeout must cover the request and its response body");
  } finally { clearTimeout(keepAlive); }
});

test("desktop provider vault cancels oversized streamed replies before parsing", async () => {
  const { DesktopApiProviderVaultBridge } = await import("./provider-brain-native-vault.ts");
  let reads = 0;
  let canceled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      reads++;
      controller.enqueue(new Uint8Array(reads === 1 ? MAX_DESKTOP_VAULT_RESPONSE_BYTES : 1));
    },
    cancel() { canceled = true; },
  }, { highWaterMark: 0 });
  const bridge = new DesktopApiProviderVaultBridge("owner", undefined, (async () => new Response(stream)) as typeof fetch);
  await assert.rejects(bridge.read("openai"), /response exceeded the size limit/i);
  assert.equal(reads, 2);
  assert.equal(canceled, true);
});

test("iOS and Android native vault bridges time out missing host acknowledgements", async () => {
  const { WKWebViewProviderVaultBridge, AndroidWebViewProviderVaultBridge } = await import("./provider-brain-native-vault.ts");
  const ios = new WKWebViewProviderVaultBridge({ postMessage: async () => new Promise(() => undefined) }, 15);
  const androidNative: { onmessage?: (event: { data: string }) => void; postMessage(message: string): void } = { postMessage: () => undefined };
  const android = new AndroidWebViewProviderVaultBridge(androidNative, undefined, 15);
  const keepAlive = setTimeout(() => undefined, 100);
  try {
    await assert.rejects(ios.read("openai"), /timed out/);
    await assert.rejects(android.read("openai"), /timed out/);
  } finally { clearTimeout(keepAlive); }
});

test("native bridge rejects invalid provider ids and malformed native replies", async () => {
  const bridge = new WKWebViewProviderVaultBridge({ postMessage: async () => ({ ok: false }) });
  await assert.rejects(bridge.read("../openai"));
  await assert.rejects(bridge.read("openai"));
});

test("native bridge never falls back to browser storage when host bridge is missing", () => {
  assert.throws(() => new WKWebViewProviderVaultBridge({} as never), /Native iOS provider vault is unavailable/);
});


test("Android native bridge uses asynchronous callbacks and round-trips payloads", async () => {
  const files = new Map<string, string>();
  const native: { onmessage?: (event: { data: string }) => void; postMessage(message: string): void } = {
    postMessage: (message: string) => {
      const request = JSON.parse(message) as { callbackId: string; operation: string; providerId: string; plaintextBase64?: string };
      let result: { ok: true; plaintextBase64?: string } | null = { ok: true };
      if (request.operation === "write") files.set(request.providerId, request.plaintextBase64!);
      if (request.operation === "read") result = { ok: true, plaintextBase64: files.get(request.providerId) };
      if (request.operation === "remove") files.delete(request.providerId);
      native.onmessage?.({ data: JSON.stringify({ callbackId: request.callbackId, result, error: null }) });
    },
  };
  const { AndroidWebViewProviderVaultBridge } = await import("./provider-brain-native-vault.ts");
  const bridge = new AndroidWebViewProviderVaultBridge(native);
  const payload = JSON.stringify({ providerId: "gemini", token: "fixture-only" });
  await bridge.write("gemini", payload);
  assert.equal(await bridge.read("gemini"), payload);
  await bridge.remove("gemini");
});

test("Android native bridge rejects invalid IDs and native errors", async () => {
  const native: { onmessage?: (event: { data: string }) => void; postMessage(message: string): void } = {
    postMessage: (message: string) => {
      const request = JSON.parse(message) as { callbackId: string };
      native.onmessage?.({ data: JSON.stringify({ callbackId: request.callbackId, result: null, error: "Key invalidated" }) });
    },
  };
  const { AndroidWebViewProviderVaultBridge } = await import("./provider-brain-native-vault.ts");
  const bridge = new AndroidWebViewProviderVaultBridge(native);
  await assert.rejects(bridge.read("../gemini"));
  await assert.rejects(bridge.read("gemini"), /Key invalidated/);
});


test("native vault initialization is owner-scoped and never overwrites an existing payload", async () => {
  const { initializeOrUnlockProviderBrainVault } = await import("./provider-brain-native-vault.ts");
  const files = new Map<string, string>();
  const store = {
    read: async (id: string) => {
      const value = files.get(id);
      if (value === undefined) throw new Error("Provider vault does not exist.");
      return value;
    },
    write: async (id: string, value: string) => { files.set(id, value); },
    remove: async (id: string) => { files.delete(id); },
  };
  const first = await initializeOrUnlockProviderBrainVault(store, "owner-a", () => 1_700_000_000_000);
  assert.equal(first.created, true);
  const saved = files.get(first.providerId);
  const second = await initializeOrUnlockProviderBrainVault(store, "owner-a", () => 1_800_000_000_000);
  assert.equal(second.created, false);
  assert.equal(files.get(first.providerId), saved);
  const other = await initializeOrUnlockProviderBrainVault(store, "owner-b", () => 1_700_000_000_000);
  assert.notEqual(other.providerId, first.providerId);
});

test("native vault initialization preserves corrupt or authentication-blocked vaults", async () => {
  const { initializeOrUnlockProviderBrainVault } = await import("./provider-brain-native-vault.ts");
  let writes = 0;
  const store = {
    read: async () => { throw new Error("Device authentication failed."); },
    write: async () => { writes++; },
    remove: async () => {},
  };
  await assert.rejects(initializeOrUnlockProviderBrainVault(store, "owner-a"));
  assert.equal(writes, 0);
});
