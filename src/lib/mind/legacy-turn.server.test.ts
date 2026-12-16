import assert from "node:assert/strict";
import { test } from "node:test";
import { completeLegacyModelReply, type LegacyPreparedTurn, type LegacyTurnDependencies } from "./legacy-turn.server.ts";

function baseTurn(overrides: Partial<LegacyPreparedTurn> = {}): LegacyPreparedTurn {
  return {
    assembled: { messages: [{ role: "user", content: "hello" }], usedIds: [] },
    memory: "off",
    model: "grok-4.5",
    modelTier: {
      selected: "Fast",
      resolved: "Fast",
      model: "grok-4.5",
      reason: "test",
      params: { temperature: 0.2, max_tokens: 128, reasoning_effort: "low" },
    },
    userId: "owner-1",
    ...overrides,
  };
}

test("completeLegacyModelReply refuses blank userId before invoking halt dependency", async () => {
  let haltCalls = 0;
  let fetchCalls = 0;
  const result = await completeLegacyModelReply(baseTurn({ userId: "   " }), {
    halt: async () => { haltCalls++; return "off"; },
    fetchImpl: async () => { fetchCalls++; throw new Error("must not call"); },
  });
  assert.equal(result.ok, false);
  assert.equal("dispatched" in result && result.dispatched, false);
  assert.equal(haltCalls, 0);
  assert.equal(fetchCalls, 0);
});

test("completeLegacyModelReply refuses halted or unknown stop state before dispatch", async () => {
  let fetchCalls = 0;
  const halted = await completeLegacyModelReply(baseTurn(), {
    halt: async () => "on",
    fetchImpl: async () => { fetchCalls++; throw new Error("must not call"); },
  });
  const unknown = await completeLegacyModelReply(baseTurn(), {
    halt: async () => "unknown",
    fetchImpl: async () => { fetchCalls++; throw new Error("must not call"); },
  });
  assert.equal(halted.ok, false);
  assert.equal("dispatched" in halted && halted.dispatched, false);
  assert.equal(unknown.ok, false);
  assert.equal("dispatched" in unknown && unknown.dispatched, false);
  assert.equal(fetchCalls, 0);
});

test("completeLegacyModelReply refuses without calling xAI while the owner grok breaker is open, then recovers", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 1_500_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
  const key = "owner:owner-1:grok";
  let calls = 0;
  const failing = (async () => { calls += 1; return new Response("down", { status: 503 }); }) as typeof fetch;
  const deps = (fetchImpl: typeof fetch) => ({
    halt: async () => "off" as const,
    memory: async () => ({ ok: true as const }),
    catalogue: async () => ({ ok: true as const, availability: "unverified" as const, verifiedInference: false as const }),
    credential: () => ({ ok: true as const, key: "synthetic-key" }),
    finance: undefined,
    fetchImpl,
    circuits,
  });
  for (let i = 0; i < 2; i += 1) {
    const failed = await completeLegacyModelReply(baseTurn(), deps(failing));
    assert.equal(failed.ok, false);
  }
  assert.equal(circuits.snapshot(key)?.state, "open");
  const before = calls;
  const paused = await completeLegacyModelReply(baseTurn(), deps(failing));
  assert.equal(paused.ok, false);
  if (!paused.ok) assert.match(paused.error, /paused after repeated upstream failures/);
  assert.equal(calls, before, "no xAI request while the breaker is open");
  clock += 6_000;
  const healthy = await completeLegacyModelReply(baseTurn(), deps((async () => Response.json({ choices: [{ message: { content: "ok" } }] })) as typeof fetch));
  assert.equal(healthy.ok, true);
  assert.equal(circuits.snapshot(key)?.state, "closed");
});

test("legacy model reply half-open trials resolve on an empty 2xx reply and a client refusal", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 4_500_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-1:grok";
  const deps = (fetchImpl: typeof fetch) => ({
    halt: async () => "off" as const,
    memory: async () => ({ ok: true as const }),
    catalogue: async () => ({ ok: true as const, availability: "unverified" as const, verifiedInference: false as const }),
    credential: () => ({ ok: true as const, key: "synthetic-key" }),
    finance: undefined,
    fetchImpl,
    circuits,
  });
  await completeLegacyModelReply(baseTurn(), deps((async () => new Response("{}", { status: 503 })) as typeof fetch));
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  const empty = await completeLegacyModelReply(baseTurn(), deps((async () => Response.json({ choices: [] })) as typeof fetch));
  assert.equal(empty.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a 2xx empty reply is a live xAI answer");
  await completeLegacyModelReply(baseTurn(), deps((async () => new Response("{}", { status: 503 })) as typeof fetch));
  clock += 5_000;
  // A 2xx reply whose body breaks mid-read is a shape defect: the lease must close.
  await completeLegacyModelReply(baseTurn(), deps((async () => new Response("{}", { status: 503 })) as typeof fetch));
  clock = Date.parse(circuits.snapshot(key)?.openUntil ?? new Date(clock).toISOString()) + 1;
  const broken = (async () => ({ ok: true, status: 200, headers: new Headers(), text: async () => { throw new TypeError("body stream broke"); } })) as unknown as typeof fetch;
  const brokenReply = await completeLegacyModelReply(baseTurn(), deps(broken));
  assert.equal(brokenReply.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a 2xx whose body broke is not an outage");
  await completeLegacyModelReply(baseTurn(), deps((async () => new Response("{}", { status: 503 })) as typeof fetch));
  clock = Date.parse(circuits.snapshot(key)?.openUntil ?? new Date(clock).toISOString()) + 1;
  const refused = await completeLegacyModelReply(baseTurn(), deps((async () => new Response("{}", { status: 400 })) as typeof fetch));
  assert.equal(refused.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed");
});

test("legacy model reply releases a half-open trial when the pre-dispatch reservation refuses", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 5_500_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-1:grok";
  let allow = true;
  const reserve = (async () => allow
    ? { ok: true as const, reservationId: "res-1" }
    : { ok: false as const, error: "Daily budget reached. Nothing was sent.", status: 402 }) as unknown as never;
  const settle = (async () => ({ ok: true as const })) as unknown as never;
  const reservation = { reserve, settle } as unknown as NonNullable<LegacyTurnDependencies["finance"]>;
  const deps = (fetchImpl: typeof fetch, finance?: LegacyTurnDependencies["finance"]) => ({
    halt: async () => "off" as const,
    memory: async () => ({ ok: true as const }),
    catalogue: async () => ({ ok: true as const, availability: "unverified" as const, verifiedInference: false as const }),
    credential: () => ({ ok: true as const, key: "synthetic-key" }),
    finance,
    fetchImpl,
    circuits,
  });
  await completeLegacyModelReply(baseTurn(), deps((async () => new Response("{}", { status: 503 })) as typeof fetch, reservation));
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 6_000;
  allow = false;
  let sent = 0;
  const blocked = await completeLegacyModelReply(baseTurn(), deps((async () => { sent++; return Response.json({ choices: [{ message: { content: "hi" } }] }); }) as typeof fetch, reservation));
  assert.equal(blocked.ok, false);
  assert.match(blocked.error ?? "", /Daily budget reached/);
  assert.equal(sent, 0, "the reservation refusal sends no provider request");
  assert.equal(circuits.snapshot(key)?.state, "closed", "a local pre-dispatch reservation refusal is not an outage");
});

test("a legacy reply whose 2xx body read is aborted by the deadline records an outage", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 6_500_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-1:grok";
  const deps = (fetchImpl: typeof fetch) => ({
    halt: async () => "off" as const,
    memory: async () => ({ ok: true as const }),
    catalogue: async () => ({ ok: true as const, availability: "unverified" as const, verifiedInference: false as const }),
    credential: () => ({ ok: true as const, key: "synthetic-key" }),
    finance: undefined,
    fetchImpl,
    circuits,
  });
  await completeLegacyModelReply(baseTurn(), deps((async () => new Response("{", { status: 503 })) as typeof fetch));
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  // 2xx status arrived, but the body read threw the 25 s deadline's TimeoutError.
  const timedOut = (async () => ({
    ok: true, status: 200, headers: new Headers(),
    text: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
  })) as unknown as typeof fetch;
  const reply = await completeLegacyModelReply(baseTurn(), deps(timedOut));
  assert.equal(reply.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "open", "a body-read timeout must stay an outage");
});
