import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getPaperclipSnapshot, paperclipConfig, paperclipOwnerAllowed } from "./paperclip-bridge.server.ts";

describe("paperclip-bridge.server owner and SSRF boundaries", () => {
  it("allows only the explicitly bound owner user id", () => {
    assert.equal(paperclipOwnerAllowed("owner-1", { PAPERCLIP_OWNER_USER_ID: "owner-1" }), true);
    assert.equal(paperclipOwnerAllowed("owner-2", { PAPERCLIP_OWNER_USER_ID: "owner-1" }), false);
    assert.equal(paperclipOwnerAllowed("owner-1", {}), false);
    assert.equal(paperclipOwnerAllowed("   ", { PAPERCLIP_OWNER_USER_ID: "   " }), false);
  });

  it("rejects HTTP, localhost, credentials, query strings, paths, and invalid company ids", () => {
    const valid = { PAPERCLIP_API_URL: "https://paperclip.example.com", PAPERCLIP_API_KEY: "k", PAPERCLIP_COMPANY_ID: "company_1" };
    assert.ok(paperclipConfig(valid));
    assert.equal(paperclipConfig({ ...valid, PAPERCLIP_API_URL: "http://paperclip.example.com" }), null);
    assert.equal(paperclipConfig({ ...valid, PAPERCLIP_API_URL: "https://localhost" }), null);
    assert.equal(paperclipConfig({ ...valid, PAPERCLIP_API_URL: "https://user:pass@paperclip.example.com" }), null);
    assert.equal(paperclipConfig({ ...valid, PAPERCLIP_API_URL: "https://paperclip.example.com/sub" }), null);
    assert.equal(paperclipConfig({ ...valid, PAPERCLIP_COMPANY_ID: "../evil" }), null);
  });

  it("reports not_configured honestly when unset and connected only after verified health/agents/runs", async () => {
    assert.equal((await getPaperclipSnapshot({})).state, "not_configured");
    const env = { PAPERCLIP_API_URL: "https://paperclip.example.com", PAPERCLIP_API_KEY: "k", PAPERCLIP_COMPANY_ID: "company_1" };
    const snap = await getPaperclipSnapshot(env, {
      pin: async () => ({ ok: true, hostname: "paperclip.example.com", pinnedAddress: "93.184.216.34", addresses: ["93.184.216.34"] }),
      request: async (url) => {
        if (url.pathname === "/api/health") return { ok: true, status: 200, text: async () => JSON.stringify({ status: "ok" }) };
        if (url.pathname.endsWith("/agents")) return { ok: true, status: 200, text: async () => JSON.stringify([{ id: "a1", name: "Scout", role: "research", status: "idle" }]) };
        return { ok: true, status: 200, text: async () => JSON.stringify([{ id: "r1", agentId: "a1", status: "ok", startedAt: null, finishedAt: null }]) };
      },
    });
    assert.equal(snap.state, "connected");
    assert.equal(snap.agents.length, 1);
    assert.equal(snap.runs.length, 1);
  });
});
