import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emailFromGoogleUserinfo, googleAccountIdentity, googleUserinfoCircuitKey } from "./google-account.server.ts";
import { CircuitRegistry } from "../integration-resilience.ts";

describe("google account email", () => {
  it("keeps a real mailbox and ignores a scope name", () => {
    assert.equal(emailFromGoogleUserinfo({ email: "emzylavish@gmail.com" }), "emzylavish@gmail.com");
    assert.equal(emailFromGoogleUserinfo({ email: "userinfo.email" }), null);
    assert.equal(emailFromGoogleUserinfo({}), null);
  });
});

function stub(status: number, body: unknown, counter: { calls: number }): typeof fetch {
  const fn = async () => { counter.calls += 1; return new Response(JSON.stringify(body), { status }); };
  return fn as unknown as typeof fetch;
}

describe("google userinfo circuit breaker", () => {
  it("refuses while open without calling Google, counts 5xx only, and closes on a real identity", async () => {
    let clock = 9_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    const counter = { calls: 0 };
    const lookup = (status: number, body: unknown) => googleAccountIdentity("synthetic-token", stub(status, body, counter), 1_000, circuits);
    assert.deepEqual(await lookup(200, { email: "a@b.co", sub: "sub-1" }), { email: "a@b.co", subject: "sub-1" });
    assert.equal(circuits.snapshot(googleUserinfoCircuitKey)?.state, "closed", "a valid identity does not open a breaker");
    assert.equal(await lookup(401, {}), null);
    assert.equal(circuits.snapshot(googleUserinfoCircuitKey)?.consecutiveFailures ?? 0, 0, "401 is not an upstream failure");
    assert.equal(await lookup(503, {}), null);
    assert.equal(await lookup(503, {}), null);
    assert.equal(circuits.snapshot(googleUserinfoCircuitKey)?.state, "open");
    const before = counter.calls;
    assert.equal(await lookup(503, {}), null, "a paused lookup resolves null");
    assert.equal(counter.calls, before, "no userinfo request while the breaker is open");
    clock += 6_000;
    assert.deepEqual(await lookup(200, { email: "a@b.co", sub: "sub-2" }), { email: "a@b.co", subject: "sub-2" });
    assert.equal(circuits.snapshot(googleUserinfoCircuitKey)?.state, "closed");
  });

  it("resolves a half-open trial on a 401 refusal and on an identity-less 2xx body", async () => {
    let clock = 12_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const counter = { calls: 0 };
    const lookup = (status: number, body: unknown) => googleAccountIdentity("synthetic-token", stub(status, body, counter), 1_000, circuits);
    await lookup(503, {});
    assert.equal(circuits.snapshot(googleUserinfoCircuitKey)?.state, "open");
    clock += 5_000;
    assert.equal(await lookup(401, {}), null);
    assert.equal(circuits.snapshot(googleUserinfoCircuitKey)?.state, "closed", "a 401 refusal is a live Google answer");
    await lookup(503, {});
    clock += 5_000;
    assert.equal(await lookup(200, {}), null);
    assert.equal(circuits.snapshot(googleUserinfoCircuitKey)?.state, "closed", "an identity-less 2xx body is not an outage");
  });
});

describe("google userinfo response bounds", () => {
  it("cancels an oversized userinfo body and returns no identity", async () => {
    let reads = 0;
    let canceled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        reads++;
        controller.enqueue(new Uint8Array(reads === 1 ? 64_000 : 1));
        if (reads === 2) controller.enqueue(new Uint8Array(8_000));
      },
      cancel() { canceled = true; },
    });
    const fetch = (async () => new Response(stream, { status: 200 })) as unknown as typeof globalThis.fetch;
    assert.equal(await googleAccountIdentity("synthetic-token", fetch), null);
    assert.equal(reads, 2);
    assert.equal(canceled, true);
  });
});

describe("google userinfo timeout trial settlement", () => {
  it("records a body TimeoutError during a half-open trial even before the local deadline signal fires", async () => {
    let clock = 14_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    await googleAccountIdentity("synthetic-token", stub(503, {}, { calls: 0 }), 1_000, circuits);
    assert.equal(circuits.snapshot(googleUserinfoCircuitKey)?.state, "open");
    clock += 5_000;
    const timedOut = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      json: async () => { throw Object.assign(new Error("The body read timed out"), { name: "TimeoutError" }); },
    })) as unknown as typeof fetch;
    assert.equal(await googleAccountIdentity("synthetic-token", timedOut, 1_000, circuits), null);
    assert.equal(circuits.snapshot(googleUserinfoCircuitKey)?.state, "open", "body TimeoutError reopens trial independently of local abort timer");
  });

  it("records a failure when our own deadline fires during a half-open trial", async () => {
    let clock = 15_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    await googleAccountIdentity("synthetic-token", stub(503, {}, { calls: 0 }), 1_000, circuits);
    assert.equal(circuits.snapshot(googleUserinfoCircuitKey)?.state, "open");
    clock += 5_000;
    const hanging = (() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;
    const deadline = await googleAccountIdentity("synthetic-token", hanging, 5, circuits);
    assert.equal(deadline, null);
    // An upstream timeout is an outage: the breaker reopens instead of staying leased.
    assert.equal(circuits.snapshot(googleUserinfoCircuitKey)?.state, "open", "a timeout counts toward the breaker");
  });
});
