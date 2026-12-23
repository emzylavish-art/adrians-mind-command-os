import assert from "node:assert/strict";
import { test } from "node:test";
import { executeFleetGmail, type FleetAdapterDeps } from "./fleet-gmail.ts";
import type { ExternalFleetRequest } from "./fleet-external.ts";
import type { StoredConnection } from "./connectors/store.ts";

const connection: StoredConnection = { ownerId: "owner", connector: "gmail", accessTokenEnc: "fixture-encrypted", accountLabel: "owner@example.test", connectedAt: "2026-11-25T12:00:00.000Z", scopes: "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send" };
const request: ExternalFleetRequest = { action: "gmail_send", runId: "run-fixture", stepId: "step-1", accountId: "owner@example.test", goal: "in:inbox", instructions: "", results: [], provider: null, modelTier: null, input: { accountId: "owner@example.test", connectionVersion: connection.connectedAt, recipients: ["recipient@example.test"], subject: "Hello", body: "Synthetic message" } };
function deps(fetcher: typeof fetch, stored = connection): FleetAdapterDeps { return { fetch: fetcher, connection: async () => stored, decrypt: () => "fake-token", env: {} }; }
function json(value: unknown, status = 200) { return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } }); }

test("Gmail adapter validates selected account and scope before dispatching, then binds provider acceptance to its ID", async () => {
  const calls: string[] = [];
  const result = await executeFleetGmail("owner", request, deps(async (url, init) => {
    calls.push(String(url));
    if (String(url).endsWith("/profile")) return json({ emailAddress: "owner@example.test" });
    assert.equal(String(url), "https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
    assert.equal(init!.redirect, "error");
    const mime = Buffer.from(JSON.parse(String(init!.body)).raw, "base64url").toString();
    assert.match(mime, /To: recipient@example\.test/);
    assert.match(mime, /Message-ID:/);
    return json({ id: "provider-message-1" });
  }));
  assert.equal(calls.length, 2);
  assert.ok(result.ok && "accountId" in result);
  assert.equal(result.accountId, "owner@example.test");
  assert.equal(result.operationId, "provider-message-1");
  assert.match(result.text, /not recipient delivery/);
});

test("a reconnect, account mismatch, missing scope, or different owner blocks before any network request", async () => {
  for (const change of [{ connectedAt: "2026-11-25T12:01:00.000Z" }, { accountLabel: "other@example.test" }, { scopes: "" }, { ownerId: "other-owner" }]) {
    let calls = 0;
    const result = await executeFleetGmail("owner", request, deps(async () => { calls++; return json({}); }, { ...connection, ...change }));
    assert.equal(calls, 0); assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.outcome, "not_sent");
  }
});

test("a token pointing to another Google account cannot send from the reviewed account", async () => {
  let calls = 0;
  const result = await executeFleetGmail("owner", request, deps(async () => { calls++; return json({ emailAddress: "other@example.test" }); }));
  assert.equal(calls, 1); assert.equal(result.ok, false);
});

test("send acknowledgment loss is unknown and never retried inside the adapter", async () => {
  let sends = 0;
  const result = await executeFleetGmail("owner", request, deps(async url => {
    if (String(url).endsWith("/profile")) return json({ emailAddress: "owner@example.test" });
    sends++; throw Error("lost response after provider accepted");
  }));
  assert.equal(sends, 1); assert.ok(!result.ok);
  assert.equal(result.outcome, "unknown");
});

test("header injection and malformed recipients fail without sending", async () => {
  for (const input of [{ ...request.input, subject: "Hello\r\nBcc: unintended@example.test" }, { ...request.input, recipients: ["a@example.test\r\nBcc: b@example.test"] }]) {
    let sends = 0;
    const result = await executeFleetGmail("owner", { ...request, input }, deps(async url => {
      if (String(url).endsWith("/profile")) return json({ emailAddress: "owner@example.test" });
      sends++; return json({ id: "must-not-send" });
    }));
    assert.equal(result.ok, false); assert.equal(sends, 0);
  }
});

test("Gmail profile response byte cap cancels oversized streams before parsing", async () => {
  let reads = 0;
  let canceled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      reads++;
      controller.enqueue(new Uint8Array(reads === 1 ? 500_000 : 1));
      if (reads === 2) controller.enqueue(new Uint8Array(20_000));
    },
    cancel() { canceled = true; },
  });
  const result = await executeFleetGmail("owner", request, deps(async () => new Response(stream, { status: 200 })));
  assert.equal(result.ok, false);
  assert.equal(result.outcome, "not_sent");
  assert.match(result.error, /unreadable profile response/i);
  assert.equal(reads, 2);
  assert.equal(canceled, true);
});

test("read success with no messages remains an honest empty result", async () => {
  const result = await executeFleetGmail("owner", { ...request, action: "gmail_read" }, deps(async url => String(url).endsWith("/profile") ? json({ emailAddress: "owner@example.test" }) : json({ messages: [] })));
  assert.ok(result.ok); assert.match(result.text, /no matching messages/);
});

test("read extracts bounded previews and discloses further pages", async () => {
  const result = await executeFleetGmail("owner", { ...request, action: "gmail_read" }, deps(async url => {
    if (String(url).endsWith("/profile")) return json({ emailAddress: "owner@example.test" });
    if (String(url).includes("/messages?")) return json({ messages: [{ id: "msg-1" }], nextPageToken: "next" });
    return json({ id: "msg-1", snippet: "Fixture passage" });
  }));
  assert.ok(result.ok); assert.match(result.text, /Fixture passage/); assert.match(result.text, /not complete messages/); assert.match(result.text, /More results/);
});

test("pauses Gmail after repeated upstream failures without reading or sending, and recovers after the cooldown", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 1_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
  let calls = 0;
  let failProfile = true;
  const fetcher = (async (url: string) => {
    calls += 1;
    if (failProfile) return json({}, 503);
    if (String(url).endsWith("/profile")) return json({ emailAddress: "owner@example.test" });
    return json({ id: "provider-message-2" });
  }) as unknown as typeof fetch;
  const withCircuit: FleetAdapterDeps = { ...deps(fetcher), circuits };

  for (let attempt = 0; attempt < 2; attempt++) {
    const failed = await executeFleetGmail("owner", request, withCircuit);
    assert.equal(failed.ok, false);
    if (!failed.ok) assert.equal(failed.outcome, "not_sent");
  }
  assert.equal(circuits.snapshot("owner:owner:gmail:send")?.state, "open");
  const callsBeforePause = calls;
  const paused = await executeFleetGmail("owner", request, withCircuit);
  assert.equal(paused.ok, false);
  if (!paused.ok) {
    assert.equal(paused.outcome, "not_sent");
    assert.match(paused.error, /paused after repeated upstream failures/);
    assert.match(paused.error, /Nothing was read or sent/);
  }
  assert.equal(calls, callsBeforePause, "an open circuit makes no Gmail request");

  clock += 6_000;
  failProfile = false;
  const recovered = await executeFleetGmail("owner", request, withCircuit);
  assert.equal(recovered.ok, true);
  assert.equal(circuits.snapshot("owner:owner:gmail:send")?.state, "closed");

  // An account mismatch is not an upstream failure.
  const fresh = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
  const mismatch = await executeFleetGmail("owner", request, {
    ...deps((async () => json({ emailAddress: "other@example.test" })) as unknown as typeof fetch),
    circuits: fresh,
  });
  assert.equal(mismatch.ok, false);
  assert.equal(fresh.snapshot("owner:owner:gmail:send")?.consecutiveFailures, 0);
});



test("Gmail verification and read trials resolve on a client refusal", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 20_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner:gmail:send";
  const run = (status: number) => executeFleetGmail("owner", request, {
    ...deps((async () => json({}, status)) as unknown as typeof fetch),
    circuits, circuitKey: key,
  } as unknown as FleetAdapterDeps);
  await run(503);
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  await run(401);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a 401 refusal is a live Gmail answer");
});

test("an unreadable Gmail 2xx receipt and a 404 send refusal resolve a half-open send trial", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 21_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner:gmail:send";
  let profileStatus = 503;
  let sendStatus = 200;
  let sendBody = "{}";
  const run = () => executeFleetGmail("owner", request, {
    ...deps((async (url: string | URL | Request) => {
      if (String(url).endsWith("/profile")) return json({ emailAddress: "owner@example.test" }, profileStatus);
      return new Response(sendBody, { status: sendStatus, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch),
    circuits,
  } as unknown as FleetAdapterDeps);
  // A profile 503 is a real outage and opens the send breaker.
  const failed = await run();
  assert.equal(failed.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  profileStatus = 200; sendStatus = 200; sendBody = "not json";
  const unreadable = await run();
  assert.equal(unreadable.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a 2xx unreadable receipt is an answer, not an outage");
  profileStatus = 503;
  await run();
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  profileStatus = 200; sendStatus = 404; sendBody = "{}";
  const refused = await run();
  assert.equal(refused.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a 404 send refusal is a live Gmail answer");
});

test("a Gmail post-admission input refusal and a lost send response both release the half-open lease", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 20_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner:gmail:send";
  const failing = (async () => json({}, 503)) as unknown as typeof fetch;
  const down = await executeFleetGmail("owner", request, { ...deps(failing), circuits });
  assert.equal(down.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 6_000;
  // The reviewed input is rejected locally after admission: nothing was sent.
  let sends = 0;
  const healthyProfile = (async (url: string) => {
    if (String(url).endsWith("/profile")) return json({ emailAddress: "owner@example.test" });
    sends++;
    return json({ id: "must-not-send" });
  }) as unknown as typeof fetch;
  const injected = await executeFleetGmail("owner", { ...request, input: { ...request.input, subject: "Hello\r\nBcc: unintended@example.test" } }, { ...deps(healthyProfile), circuits });
  assert.equal(injected.ok, false);
  assert.equal(sends, 0, "the local refusal never reaches the send endpoint");
  assert.equal(circuits.snapshot(key)?.state, "closed", "a local input refusal must release the trial lease");
  // A lost response after the send was attempted is an unknown outcome, not proof of an outage.
  circuits.failure(key, { status: 503 });
  clock += 6_000;
  const lost = await executeFleetGmail("owner", request, {
    ...deps((async (url: string) => {
      if (String(url).endsWith("/profile")) return json({ emailAddress: "owner@example.test" });
      throw Error("lost response after provider accepted");
    }) as unknown as typeof fetch),
    circuits,
  });
  assert.equal(lost.ok, false);
  if (!lost.ok) assert.equal(lost.outcome, "unknown");
  assert.equal(circuits.snapshot(key)?.state, "closed", "a lost send response must not hold the half-open lease");
});

test("a local token-refresh throw after Gmail breaker admission releases the half-open trial", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let now = 20_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 60_000 });
  const key = "owner:owner:gmail:send";
  // Open the breaker with a transport-level outage first.
  const dead: FleetAdapterDeps = { ...deps(async () => { throw new Error("fixture down"); }), circuits };
  await executeFleetGmail("owner", request, dead);
  assert.equal(circuits.snapshot(key)?.state, "open");
  now = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
  // The cooldown elapsed: a token refresh that throws locally must release the
  // admitted lease instead of escaping and holding it half-open.
  const failingRefresh: FleetAdapterDeps = {
    ...deps(async () => json({ emailAddress: "owner@example.test" })),
    circuits,
    accessToken: async () => { throw new Error("local refresh storage unavailable"); },
  };
  let threw = false;
  let outcome: Awaited<ReturnType<typeof executeFleetGmail>> | null = null;
  try { outcome = await executeFleetGmail("owner", request, failingRefresh); }
  catch { threw = true; }
  assert.equal(threw, false, "a local token-refresh throw must be reported, not thrown out");
  assert.equal(outcome?.ok, false);
  if (outcome && !outcome.ok) assert.equal(outcome.outcome, "not_sent");
  assert.equal(circuits.snapshot(key)?.state, "closed", "the local refresh throw must release the half-open lease");
});

test("a Gmail 2xx receipt body timeout reopens the half-open send breaker without replay", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 22_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner:gmail:send";
  circuits.failure(key, { status: 503 });
  clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
  let sends = 0;
  const result = await executeFleetGmail("owner", request, {
    ...deps((async (url: string | URL | Request) => {
      if (String(url).endsWith("/profile")) return json({ emailAddress: "owner@example.test" });
      sends += 1;
      return { ok: true, status: 200, text: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); } } as unknown as Response;
    }) as unknown as typeof fetch),
    circuits,
  });
  assert.equal(result.ok, false);
  assert.equal(result.outcome, "unknown");
  assert.equal(sends, 1, "the uncertain email send is never replayed");
  assert.equal(circuits.snapshot(key)?.state, "open", "a receipt body timeout must record an outage");

  clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
  const controller = new AbortController();
  sends = 0;
  const normalized = await executeFleetGmail("owner", request, {
    ...deps((async (url: string | URL | Request) => {
      if (String(url).endsWith("/profile")) return json({ emailAddress: "owner@example.test" });
      sends += 1;
      return {
        ok: true, status: 200, headers: new Headers(),
        text: async () => {
          controller.abort(new DOMException("The operation timed out", "TimeoutError"));
          throw new TypeError("The operation was aborted");
        },
      } as unknown as Response;
    }) as unknown as typeof fetch),
    circuits, signal: controller.signal,
  });
  assert.equal(normalized.ok, false);
  assert.equal(normalized.outcome, "unknown", "a sent mail with unreadable timed-out receipt keeps unknown delivery state");
  assert.equal(sends, 1, "normalized receipt failure never replays the email send");
  assert.equal(circuits.snapshot(key)?.state, "open", "normalized timeout reason reopens the half-open send breaker");
});

test("a Gmail message-detail outage keeps the read breaker open", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 24_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner:gmail:read";
  const readRequest: ExternalFleetRequest = { ...request, action: "gmail_read" };
  circuits.failure(key, { status: 503 });
  clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
  const result = await executeFleetGmail("owner", readRequest, {
    ...deps((async (url: string | URL | Request) => {
      const path = String(url);
      if (path.endsWith("/profile")) return json({ emailAddress: "owner@example.test" });
      if (path.includes("/messages?")) return json({ messages: [{ id: "msg-detail-outage" }] });
      return json({ error: "temporarily unavailable" }, 503);
    }) as typeof fetch), circuits,
  });
  assert.equal(result.ok, false);
  assert.equal(result.outcome, "rejected");
  assert.equal(circuits.snapshot(key)?.state, "open", "a message-detail 503 must reopen the half-open read breaker");
});

test("a normalized Gmail read-body timeout reopens the read breaker", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 23_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner:gmail:read";
  const readRequest: ExternalFleetRequest = { ...request, action: "gmail_read" };
  await executeFleetGmail("owner", readRequest, {
    ...deps((async () => new Response("down", { status: 503 })) as typeof fetch), circuits,
  });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
  const controller = new AbortController();
  const normalized = await executeFleetGmail("owner", readRequest, {
    ...deps((async (url: string | URL | Request) => {
      if (String(url).endsWith("/profile")) return json({ emailAddress: "owner@example.test" });
      return {
        ok: true, status: 200, headers: new Headers(),
        text: async () => {
          controller.abort(new DOMException("The operation timed out", "TimeoutError"));
          throw new TypeError("The operation was aborted");
        },
      } as unknown as Response;
    }) as typeof fetch), circuits, signal: controller.signal,
  });
  assert.equal(normalized.ok, false);
  assert.equal(normalized.outcome, "rejected", "an incomplete read is not reported as complete");
  assert.equal(circuits.snapshot(key)?.state, "open", "normalized read-body timeout must reopen the half-open circuit");
});
