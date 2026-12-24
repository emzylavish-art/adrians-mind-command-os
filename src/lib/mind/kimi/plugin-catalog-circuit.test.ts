import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CircuitRegistry } from "../integration-resilience.ts";
import { kimiPluginCircuitKey } from "./plugin-catalog.server.ts";

describe("kimi plugin catalog circuit key", () => {
  it("scopes the breaker per owner and admits/reopens through the shared registry contract", () => {
    assert.equal(kimiPluginCircuitKey("owner-a"), "owner:owner-a:kimi:plugins");
    assert.notEqual(kimiPluginCircuitKey("owner-a"), kimiPluginCircuitKey("owner-b"));
    let clock = 1_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    const key = kimiPluginCircuitKey("owner-a");
    for (let i = 0; i < 2; i += 1) {
      const admitted = circuits.admit(key);
      assert.equal(admitted.allowed, true);
      circuits.failure(key, { status: 503 });
    }
    const open = circuits.admit(key);
    assert.equal(open.allowed, false);
    assert.ok(open.retryAt);
    assert.equal(circuits.snapshot(kimiPluginCircuitKey("owner-b")), undefined, "another owner is unaffected");
    clock += 6_000;
    assert.equal(circuits.admit(key).allowed, true, "half-open trial admitted after cooldown");
    circuits.success(key);
    assert.equal(circuits.snapshot(key)?.state, "closed");
  });
});

describe("kimi plugin catalogue half-open trial resolution", () => {
  it("releases a trial lease when no Kimi token is stored so no request is made", async () => {
    const { listKimiPlugins } = await import("./plugin-catalog.server.ts");
    let clock = 4_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = kimiPluginCircuitKey("owner-nt");
    circuits.failure(key, { status: 503 });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    const result = await listKimiPlugins("owner-nt", (async () => { throw new Error("fetch must not run"); }) as unknown as typeof fetch, circuits);
    assert.equal(result.ok, false);
    assert.match(result.error, /Connect Kimi Code first/);
    assert.equal(circuits.snapshot(key)?.state, "closed", "a no-request return must not hold the trial lease");
  });
});

describe("kimi plugin catalogue body-read trial resolution", () => {
  it("settles a half-open trial from the status line when the body breaks mid-read", async () => {
    const { getSql } = await import("../../db.ts");
    const { encryptSecret } = await import("../connectors/crypto.ts");
    const { listKimiPlugins } = await import("./plugin-catalog.server.ts");
    process.env.CONNECTOR_TOKEN_SECRET = "kimi-fixture-not-a-real-secret";
    const owner = "kimi-body-owner-" + Date.now();
    const token = encryptSecret("access-kimi-fixture");
    const sql = await getSql();
    await sql.query("INSERT INTO mind_oauth_connections (owner_id, connector, access_token_enc) VALUES ($1,$2,$3) ON CONFLICT (owner_id, connector) DO UPDATE SET access_token_enc=$3", [owner, "kimi", token.ciphertext]);
    let clock = 12_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = kimiPluginCircuitKey(owner);
    const down = (async () => new Response("{}", { status: 503 })) as unknown as typeof fetch;
    await listKimiPlugins(owner, down, circuits);
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    const brokenBody = (async () => ({
      ok: true, status: 200,
      body: new ReadableStream({ start(controller) { controller.error(new TypeError("stream broke")); } }),
    })) as unknown as typeof fetch;
    const result = await listKimiPlugins(owner, brokenBody, circuits);
    assert.equal(result.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "closed", "a non-timeout 2xx body break is a shape defect, not an outage");
    await listKimiPlugins(owner, down, circuits);
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
    const timedOutBody = (async () => ({
      ok: true, status: 200,
      body: new ReadableStream({ start(controller) { controller.error(Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" })); } }),
    })) as unknown as typeof fetch;
    await listKimiPlugins(owner, timedOutBody, circuits);
    assert.equal(circuits.snapshot(key)?.state, "open", "a body-read TimeoutError is a transport outage");
  });
});

describe("kimi plugin catalogue local guard trial resolution", () => {
  it("releases a half-open trial lease when the local store read throws before dispatch", async () => {
    const { getSql } = await import("../../db.ts");
    const { listKimiPlugins } = await import("./plugin-catalog.server.ts");
    const sql = await getSql();
    let clock = 13_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = kimiPluginCircuitKey("owner-guard");
    circuits.failure(key, { status: 503 });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    let fetched = 0;
    const originalQuery = sql.query.bind(sql);
    sql.query = (async () => { throw new Error("local store unavailable"); }) as unknown as typeof sql.query;
    try {
      const result = await listKimiPlugins("owner-guard", (async () => { fetched++; return new Response("{}", { status: 200 }); }) as unknown as typeof fetch, circuits);
      assert.equal(result.ok, false);
      assert.equal(fetched, 0, "no request was sent after the local store read threw");
      assert.equal(circuits.snapshot(key)?.state, "closed", "a local pre-dispatch failure is not an outage");
    } finally {
      sql.query = originalQuery;
    }
  });
});
