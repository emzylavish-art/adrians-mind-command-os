import assert from "node:assert/strict";
import test from "node:test";
import { WKWebViewProviderVaultBridge } from "./provider-brain-native-vault.ts";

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

test("native bridge rejects invalid provider ids and malformed native replies", async () => {
  const bridge = new WKWebViewProviderVaultBridge({ postMessage: async () => ({ ok: false }) });
  await assert.rejects(bridge.read("../openai"));
  await assert.rejects(bridge.read("openai"));
});

test("native bridge never falls back to browser storage when host bridge is missing", () => {
  assert.throws(() => new WKWebViewProviderVaultBridge({} as never), /Native iOS provider vault is unavailable/);
});


test("Android native bridge uses asynchronous callbacks and round-trips encrypted-host payloads", async () => {
  const files = new Map<string, string>();
  const target: { __mindOSNativeVaultComplete?: (response: string) => void } = {};
  const callback = (callbackId: string, result: unknown, error: string | null = null) => {
    target.__mindOSNativeVaultComplete?.(JSON.stringify({ callbackId, result, error }));
  };
  const native = {
    write: (providerId: string, plaintextBase64: string, callbackId: string) => {
      files.set(providerId, plaintextBase64);
      callback(callbackId, { ok: true });
    },
    read: (providerId: string, callbackId: string) => callback(callbackId, { ok: true, plaintextBase64: files.get(providerId) }),
    remove: (providerId: string, callbackId: string) => {
      files.delete(providerId);
      callback(callbackId, { ok: true });
    },
  };
  const { AndroidWebViewProviderVaultBridge } = await import("./provider-brain-native-vault.ts");
  const bridge = new AndroidWebViewProviderVaultBridge(native, target as never);
  const payload = JSON.stringify({ providerId: "gemini", token: "fixture-only" });
  await bridge.write("gemini", payload);
  assert.equal(await bridge.read("gemini"), payload);
  await bridge.remove("gemini");
});

test("Android native bridge rejects invalid IDs and native errors", async () => {
  const target: { __mindOSNativeVaultComplete?: (response: string) => void } = {};
  const native = {
    write: (_providerId: string, _payload: string, callbackId: string) => target.__mindOSNativeVaultComplete?.(JSON.stringify({ callbackId, result: null, error: "Key invalidated" })),
    read: (_providerId: string, callbackId: string) => target.__mindOSNativeVaultComplete?.(JSON.stringify({ callbackId, result: null, error: "Key invalidated" })),
    remove: (_providerId: string, callbackId: string) => target.__mindOSNativeVaultComplete?.(JSON.stringify({ callbackId, result: null, error: "Key invalidated" })),
  };
  const { AndroidWebViewProviderVaultBridge } = await import("./provider-brain-native-vault.ts");
  const bridge = new AndroidWebViewProviderVaultBridge(native, target as never);
  await assert.rejects(bridge.read("../gemini"));
  await assert.rejects(bridge.read("gemini"), /Key invalidated/);
});
