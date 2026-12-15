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
