import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { copyOwnerKey, listOwnerKeySlots } from "./owner-keys.server.ts";

describe("owner-keys.server secret boundary", () => {
  it("lists presence and last4 only without ever exposing secret values", () => {
    const secretModule = "xai-module-secret-value-9876";
    const secretMgmt = "xai-mgmt-secret-value-4321";
    const slots = listOwnerKeySlots({
      XAI_API_KEY: secretModule,
      XAI_MANAGEMENT_KEY: secretMgmt,
      XAI_VOICE_API_KEY: "",
      XAI_IMAGE_API_KEY: "",
      XAI_VIDEO_API_KEY: "",
    });
    const serialized = JSON.stringify(slots);
    assert.doesNotMatch(serialized, /xai-module-secret-value/);
    assert.doesNotMatch(serialized, /xai-mgmt-secret-value/);
    const mod = slots.find((s) => s.id === "module");
    const mgmt = slots.find((s) => s.id === "management");
    assert.deepEqual({ present: mod?.present, last4: mod?.last4 }, { present: true, last4: "9876" });
    assert.deepEqual({ present: mgmt?.present, last4: mgmt?.last4 }, { present: true, last4: "4321" });
    assert.match(mgmt?.use ?? "", /never sent to https:\/\/api\.x\.ai/i);
  });

  it("refuses copyOwnerKey in Vercel environments even when a key is present", async () => {
    const res1 = await copyOwnerKey("module", { VERCEL: "1", XAI_API_KEY: "xai-secret-1234" });
    assert.deepEqual(res1, { ok: false, error: "Copy is only available on this machine." });

    const res2 = await copyOwnerKey("module", { VERCEL_ENV: "production", XAI_API_KEY: "xai-secret-1234" });
    assert.deepEqual(res2, { ok: false, error: "Copy is only available on this machine." });
  });

  it("refuses copyOwnerKey when no loopback request context is available", async () => {
    const res = await copyOwnerKey("module", { XAI_API_KEY: "xai-secret-1234" });
    assert.equal(res.ok, false);
    assert.match(res.error, /only available on this machine/i);
  });
});
