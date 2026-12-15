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
