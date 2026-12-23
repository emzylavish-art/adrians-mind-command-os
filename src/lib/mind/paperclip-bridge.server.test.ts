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

describe("paperclip snapshot circuit breaker", () => {
  it("refuses without contacting Paperclip while the breaker is open, and recovers after cooldown", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const { PAPERCLIP_CIRCUIT_KEY } = await import("./paperclip-bridge.server.ts");
    let clock = 5_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 4_000 });
    const env = { PAPERCLIP_API_URL: "https://paperclip.example.com", PAPERCLIP_API_KEY: "k", PAPERCLIP_COMPANY_ID: "company_1" };
    const pin = async () => ({ ok: true as const, hostname: "paperclip.example.com", pinnedAddress: "93.184.216.34", addresses: ["93.184.216.34"] });
    let calls = 0;
    const failing = async () => { calls += 1; return { ok: false, status: 503, text: async () => "" }; };
    for (let i = 0; i < 2; i += 1) {
      const snap = await getPaperclipSnapshot(env, { pin, request: failing, circuits });
      assert.equal(snap.state, "unavailable");
    }
    assert.equal(circuits.snapshot(PAPERCLIP_CIRCUIT_KEY)?.state, "open");
    const before = calls;
    const paused = await getPaperclipSnapshot(env, { pin, request: failing, circuits });
    assert.equal(paused.state, "unavailable");
    assert.match(paused.message, /paused after repeated upstream failures/);
    assert.equal(calls, before, "no Paperclip request while open");
    clock += 5_000;
    const healthy = await getPaperclipSnapshot(env, {
      pin, circuits,
      request: async (url) => {
        if (url.pathname === "/api/health") return { ok: true, status: 200, text: async () => JSON.stringify({ status: "ok" }) };
        return { ok: true, status: 200, text: async () => "[]" };
      },
    });
    assert.equal(healthy.state, "connected");
    assert.equal(circuits.snapshot(PAPERCLIP_CIRCUIT_KEY)?.state, "closed");
  });

  it("resolves a half-open trial when Paperclip refuses with 403 or returns a malformed health body", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const { PAPERCLIP_CIRCUIT_KEY } = await import("./paperclip-bridge.server.ts");
    let clock = 6_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 4_000 });
    const env = { PAPERCLIP_API_URL: "https://paperclip.example.com", PAPERCLIP_API_KEY: "k", PAPERCLIP_COMPANY_ID: "company_1" };
    const pin = async () => ({ ok: true as const, hostname: "paperclip.example.com", pinnedAddress: "93.184.216.34", addresses: ["93.184.216.34"] });
    const failing = async () => ({ ok: false, status: 503, text: async () => "" });
    await getPaperclipSnapshot(env, { pin, request: failing, circuits });
    assert.equal(circuits.snapshot(PAPERCLIP_CIRCUIT_KEY)?.state, "open");
    clock += 5_000;
    const refused = await getPaperclipSnapshot(env, { pin, circuits, request: async () => ({ ok: false, status: 403, text: async () => "" }) });
    assert.equal(refused.state, "unavailable");
    assert.equal(circuits.snapshot(PAPERCLIP_CIRCUIT_KEY)?.state, "closed", "a 403 refusal is an answer, not an outage");
    await getPaperclipSnapshot(env, { pin, request: failing, circuits });
    clock += 5_000;
    const malformed = await getPaperclipSnapshot(env, { pin, circuits, request: async () => ({ ok: true, status: 200, text: async () => "\"weird\"" }) });
    assert.equal(malformed.state, "unavailable");
    assert.equal(circuits.snapshot(PAPERCLIP_CIRCUIT_KEY)?.state, "closed", "a malformed 2xx health body is not an outage");
  });
});

describe("paperclip broken health body trial resolution", () => {
  it("releases a half-open trial when a 2xx health body breaks mid-read", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const { PAPERCLIP_CIRCUIT_KEY } = await import("./paperclip-bridge.server.ts");
    let clock = 7_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 4_000 });
    const env = { PAPERCLIP_API_URL: "https://paperclip.example.com", PAPERCLIP_API_KEY: "k", PAPERCLIP_COMPANY_ID: "company_1" };
    const pin = async () => ({ ok: true as const, hostname: "paperclip.example.com", pinnedAddress: "93.184.216.34", addresses: ["93.184.216.34"] });
    const failing = async () => ({ ok: false, status: 503, text: async () => "" });
    await getPaperclipSnapshot(env, { pin, request: failing, circuits });
    assert.equal(circuits.snapshot(PAPERCLIP_CIRCUIT_KEY)?.state, "open");
    clock = Date.parse(circuits.snapshot(PAPERCLIP_CIRCUIT_KEY)?.openUntil ?? "") + 1;
    const broken = async () => ({ ok: true, status: 200, text: async () => { throw new TypeError("body stream broke"); } });
    const snap = await getPaperclipSnapshot(env, { pin, request: broken, circuits });
    assert.equal(snap.state, "unavailable");
    assert.equal(circuits.snapshot(PAPERCLIP_CIRCUIT_KEY)?.state, "closed", "a 2xx whose body broke is not an outage");
  });
});

describe("paperclip body-read timeout outage", () => {
  it("reopens the half-open breaker when the 2xx body read times out", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const { PAPERCLIP_CIRCUIT_KEY } = await import("./paperclip-bridge.server.ts");
    let clock = 8_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 4_000 });
    const env = { PAPERCLIP_API_URL: "https://paperclip.example.com", PAPERCLIP_API_KEY: "k", PAPERCLIP_COMPANY_ID: "company_1" };
    const pin = async () => ({ ok: true as const, hostname: "paperclip.example.com", pinnedAddress: "93.184.216.34", addresses: ["93.184.216.34"] });
    await getPaperclipSnapshot(env, { pin, circuits, request: async () => ({ ok: false, status: 503, text: async () => "" }) });
    assert.equal(circuits.snapshot(PAPERCLIP_CIRCUIT_KEY)?.state, "open");
    clock = Date.parse(circuits.snapshot(PAPERCLIP_CIRCUIT_KEY)?.openUntil ?? "") + 1;
    const timedOut = await getPaperclipSnapshot(env, {
      pin, circuits,
      request: async () => ({ ok: true, status: 200, text: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); } }),
    });
    assert.equal(timedOut.state, "unavailable");
    assert.equal(circuits.snapshot(PAPERCLIP_CIRCUIT_KEY)?.state, "open", "a 2xx body timeout is an outage, not a malformed answer");
    clock = Date.parse(circuits.snapshot(PAPERCLIP_CIRCUIT_KEY)?.openUntil ?? "") + 1;
    const controller = new AbortController();
    const normalized = await getPaperclipSnapshot(env, {
      pin, circuits, signal: controller.signal,
      request: async () => ({ ok: true, status: 200, text: async () => {
        controller.abort(new DOMException("The operation timed out", "TimeoutError"));
        throw new TypeError("The operation was aborted");
      } }),
    });
    assert.equal(normalized.state, "unavailable");
    assert.equal(circuits.snapshot(PAPERCLIP_CIRCUIT_KEY)?.state, "open", "normalized body timeout must reopen the trial");
  });
});
