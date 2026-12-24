import assert from "node:assert/strict";
import { test } from "node:test";
import { generateImagineImages, editImagineImage } from "./imagine.ts";
import { readOwnerVideo, startOwnerVideo, VIDEO_MODEL } from "./video.ts";
import { startVideoJob, pollVideoJob, type VideoJob, type VideoJobStore } from "./video-jobs.ts";
import { resetImagineRateLimitForTests } from "./harden.ts";
import { resetImagineSpendLedgerForTests } from "./spend-ledger.ts";
import type { MonetarySettlement } from "../financial-policy.ts";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const image = "data:image/png;base64," + png;

function oversizedVideoResponse(status: number, limit = 256_000) {
  let reads = 0;
  let canceled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      reads++;
      controller.enqueue(new Uint8Array(reads === 1 ? limit : 1));
    },
    cancel() { canceled = true; },
  }, { highWaterMark: 0 });
  return { response: new Response(body, { status, headers: { "content-type": "application/json" } }), get reads() { return reads; }, get canceled() { return canceled; } };
}

test("the shared Imagine generation/edit adapters enforce exactly one contextual account gate", async () => {
  for (const edit of [false, true]) {
    resetImagineRateLimitForTests(); resetImagineSpendLedgerForTests();
    let reserves = 0, sends = 0; const settlements: MonetarySettlement[] = [];
    const options = { apiKey: "synthetic-key", meter: { ownerId: "owner", operationId: "operation", taskId: "task" },
      reserveDispatch: async (owner: string, context: import("../financial-policy.ts").MonetaryDispatchContext) => {
        reserves++; assert.equal(owner, "owner"); assert.equal(context.provider, "xai"); assert.equal(context.model, "grok-imagine-image"); assert.equal(context.taskId, "task"); assert.equal(context.textOnly, false); assert.match(context.operationId, edit ? /image-edit$/ : /image-generate$/); assert.equal(JSON.stringify(context).includes("synthetic-key"), false);
        return { ok: true as const, reservationId: "reservation" };
      },
      settleDispatch: async (_owner: string, id: string | undefined, receipt: MonetarySettlement) => { assert.equal(id, "reservation"); settlements.push(receipt); },
      fetchImpl: async () => { sends++; return Response.json({ data: [{ b64_json: png }] }, { headers: { "x-request-id": "image-request" } }); },
    };
    const result = edit ? await editImagineImage({ prompt: "Fixture edit", imageDataUrl: image }, options) : await generateImagineImages({ prompt: "Fixture generate" }, options);
    assert.equal(result.ok, true); assert.equal(reserves, 1); assert.equal(sends, 1);
    assert.deepEqual(settlements, [{ outcome: "completed", providerRequestId: "image-request" }]);
  }
});

test("image budget rejection and invalid selections send nothing; a post-dispatch failure keeps unknown money", async () => {
  resetImagineRateLimitForTests(); resetImagineSpendLedgerForTests(); let reserves = 0, sends = 0; const settlements: MonetarySettlement[] = [];
  const options = { apiKey: "synthetic-key", meter: { ownerId: "owner" }, reserveDispatch: async () => { reserves++; return { ok: false as const, error: "Fixture cap", status: 429 }; }, fetchImpl: async () => { sends++; return Response.json({}); } };
  assert.equal((await generateImagineImages({ prompt: "Fixture" }, options)).ok, false);
  assert.equal(reserves, 1); assert.equal(sends, 0);
  assert.equal((await editImagineImage({ prompt: "Fixture", imageDataUrls: [image, "https://external.invalid/image.png"] }, options)).ok, false);
  assert.equal(reserves, 1); assert.equal(sends, 0);
  assert.equal((await generateImagineImages({ prompt: "" }, options)).ok, false);
  assert.equal((await generateImagineImages({ prompt: "Fixture" }, { ...options, apiKey: "" })).ok, false);
  assert.equal(reserves, 1);
  const failed = await generateImagineImages({ prompt: "Fixture" }, { ...options, reserveDispatch: async () => ({ ok: true, reservationId: "reservation" }), settleDispatch: async (_owner, _id, receipt) => { settlements.push(receipt); }, fetchImpl: async () => { throw new Error("Synthetic interruption"); } });
  assert.equal(failed.ok, false); assert.deepEqual(settlements, [{ outcome: "unknown" }]);
});

test("durable video claims gate one paid start; restart/status reads do not reserve or resubmit", async () => {
  const rows = new Map<string, VideoJob>();
  const store: VideoJobStore = { claim: async job => { if (rows.has(job.operationId)) return false; rows.set(job.operationId, job); return true; }, get: async (owner, id) => rows.get(id)?.ownerId === owner ? rows.get(id)! : null, byRequest: async (owner, request) => [...rows.values()].find(row => row.ownerId === owner && row.requestId === request) || null, save: async job => { rows.set(job.operationId, job); }, list: async owner => [...rows.values()].filter(row => row.ownerId === owner) };
  const operationId = "11111111-1111-4111-8111-111111111111"; let reserves = 0, sends = 0; const settlements: MonetarySettlement[] = [];
  const input = { operationId, prompt: "Fixture video", duration: 5 };
  const start = (settings: Parameters<typeof startOwnerVideo>[0]) => startOwnerVideo(settings, { ownerId: "owner", apiKey: "synthetic", operationId,
    reserve: async (_owner, context) => { reserves++; assert.equal(context.model, VIDEO_MODEL); assert.equal(context.textOnly, false); return { ok: true, reservationId: "reservation" }; },
    settle: async (_owner, _id, receipt) => { settlements.push(receipt); },
    fetchImpl: async () => { sends++; return Response.json({ request_id: "fixture-provider-request" }); },
  });
  assert.equal((await startVideoJob("owner", input, { store, start })).ok, true);
  assert.equal((await startVideoJob("owner", input, { store, start })).ok, true);
  assert.equal((await pollVideoJob("owner", { operationId }, { store, status: async () => ({ ok: true, state: "pending" }) })).ok, true);
  assert.equal(reserves, 1); assert.equal(sends, 1);
  assert.deepEqual(settlements, [{ outcome: "completed", providerRequestId: "fixture-provider-request" }]);
});

test("known unsent video failures are final failed states and consume no generation allowance", async () => {
  let reserves = 0, sends = 0;
  const options = { ownerId: "owner", apiKey: "", reserve: async () => { reserves++; return { ok: true as const }; }, fetchImpl: async () => { sends++; return Response.json({}); } };
  const missing = await startOwnerVideo({ prompt: "Fixture" }, options);
  assert.equal(missing.ok, false); if (!missing.ok) assert.equal(missing.dispatched, false);
  assert.equal(reserves, 0); assert.equal(sends, 0);
  const denied = await startOwnerVideo({ prompt: "Fixture" }, { ...options, apiKey: "synthetic", reserve: async () => ({ ok: false, status: 503, error: "Fixture ledger unavailable" }) });
  assert.equal(denied.ok, false); if (!denied.ok) assert.equal(denied.dispatched, false);
  assert.equal(sends, 0);
});

test("video generation circuit breaker: refuses while open and closes on a healthy start", async () => {
      const { CircuitRegistry } = await import("../integration-resilience.ts");
    let clock = 6_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    let calls = 0;
    const failing = (async () => { calls += 1; return new Response(JSON.stringify({ error: "down" }), { status: 503, headers: { "content-type": "application/json" } }); }) as typeof fetch;
    for (let i = 0; i < 2; i += 1) {
      const failed = await startOwnerVideo({ prompt: "Fixture video" }, { ownerId: "vid-owner", apiKey: "k", fetchImpl: failing, circuits });
      assert.equal(failed.ok, false);
    }
    assert.equal(circuits.snapshot("owner:vid-owner:media:video")?.state, "open");
    const before = calls;
    const paused = await startOwnerVideo({ prompt: "Fixture video" }, { ownerId: "vid-owner", apiKey: "k", fetchImpl: failing, circuits });
    assert.equal(paused.ok, false);
    if (!paused.ok) assert.match(paused.error, /paused after repeated upstream failures/);
    assert.equal(calls, before, "no xAI request while the breaker is open");
    const statusPaused = await readOwnerVideo("req-12345678", { ownerId: "vid-owner", apiKey: "k", fetchImpl: failing, circuits });
    assert.equal(statusPaused.ok, false);
    if (!statusPaused.ok) assert.match(statusPaused.error, /paused after repeated upstream failures/);
    clock += 6_000;
    const healthy = await startOwnerVideo({ prompt: "Fixture video" }, {
      ownerId: "vid-owner", apiKey: "k", circuits,
      fetchImpl: (async () => new Response(JSON.stringify({ request_id: "req-abcdefgh" }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch,
    });
    assert.equal(healthy.ok, true);
    assert.equal(circuits.snapshot("owner:vid-owner:media:video")?.state, "closed");
});

test("video start and status reads cap streamed JSON and keep breaker classification honest", async () => {
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  const circuits = new CircuitRegistry({ failureThreshold: 1, cooldownMs: 5_000 });
  const key = "media:video";

  const startReply = oversizedVideoResponse(200);
  const start = await startOwnerVideo({ prompt: "Fixture video" }, { apiKey: "k", circuits, fetchImpl: async () => startReply.response });
  assert.equal(start.ok, false);
  if (!start.ok) assert.match(start.error, /exceeded the size limit/i);
  assert.equal(startReply.reads, 2);
  assert.equal(startReply.canceled, true);
  assert.equal(circuits.snapshot(key)?.state, "closed", "oversize 2xx is an answered response-shape failure");

  const statusReply = oversizedVideoResponse(200);
  const status = await readOwnerVideo("req-12345678", { apiKey: "k", circuits, fetchImpl: async () => statusReply.response });
  assert.equal(status.ok, false);
  if (!status.ok) assert.match(status.error, /exceeded the size limit/i);
  assert.equal(statusReply.reads, 2);
  assert.equal(statusReply.canceled, true);
  assert.equal(circuits.snapshot(key)?.state, "closed");

  const outageReply = oversizedVideoResponse(503);
  const outage = await startOwnerVideo({ prompt: "Fixture video" }, { apiKey: "k", circuits, fetchImpl: async () => outageReply.response });
  assert.equal(outage.ok, false);
  assert.equal(outageReply.canceled, true);
  assert.equal(circuits.snapshot(key)?.state, "open", "oversized 5xx still counts as an outage");
});

test("a video status poll 2xx resolves a half-open video trial on pending, done, unreadable and refused answers", async () => {
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  let clock = 30_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:vid-trial:media:video";
  const failing = (async () => new Response("{}", { status: 503 })) as typeof fetch;
  const fail = () => readOwnerVideo("req-12345678", { ownerId: "vid-trial", apiKey: "k", fetchImpl: failing, circuits });
  await fail();
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  const pending = await readOwnerVideo("req-12345678", { ownerId: "vid-trial", apiKey: "k", circuits,
    fetchImpl: (async () => Response.json({ status: "pending" })) as typeof fetch });
  assert.equal(pending.ok, true);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a pending poll is a live answer");
  await fail();
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  const unreadable = await readOwnerVideo("req-12345678", { ownerId: "vid-trial", apiKey: "k", circuits,
    fetchImpl: (async () => new Response("not json", { status: 200 })) as typeof fetch });
  assert.equal(unreadable.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed", "an unreadable 2xx is not an outage");
  await fail();
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  const refused = await readOwnerVideo("req-12345678", { ownerId: "vid-trial", apiKey: "k", circuits,
    fetchImpl: (async () => Response.json({ error: "not found" }, { status: 404 })) as typeof fetch });
  assert.equal(refused.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a 404 refusal is a live answer");
});

test("a video start reservation refusal and an unreadable 2xx body each resolve a half-open start trial", async () => {
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  let clock = 31_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:vid-start:media:video";
  const failing = (async () => new Response("{}", { status: 503 })) as typeof fetch;
  const fail = () => startOwnerVideo({ prompt: "Fixture video" }, { ownerId: "vid-start", apiKey: "k", fetchImpl: failing, circuits });
  await fail();
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  const denied = await startOwnerVideo({ prompt: "Fixture video" }, {
    ownerId: "vid-start", apiKey: "k", circuits,
    reserve: async () => ({ ok: false as const, status: 503, error: "Fixture ledger unavailable" }),
  });
  assert.equal(denied.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a pre-dispatch reservation refusal never reached the video service");
  await fail();
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  const unreadable = await startOwnerVideo({ prompt: "Fixture video" }, {
    ownerId: "vid-start", apiKey: "k", circuits,
    fetchImpl: (async () => new Response("not json", { status: 200 })) as typeof fetch,
  });
  assert.equal(unreadable.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed", "an unreadable 2xx start body is not an outage");
});

test("video start releases a half-open trial when the budget reservation step throws", async () => {
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  let clock = 40_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:vid-reserve-throw:media:video";
  const failing = (async () => new Response("{}", { status: 503 })) as typeof fetch;
  await startOwnerVideo({ prompt: "Fixture video" }, { ownerId: "vid-reserve-throw", apiKey: "k", fetchImpl: failing, circuits });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 6_000;
  const blocked = await startOwnerVideo({ prompt: "Fixture video" }, {
    ownerId: "vid-reserve-throw", apiKey: "k", circuits, fetchImpl: failing,
    reserve: async () => { throw new Error("budget ledger unavailable"); },
  });
  assert.equal(blocked.ok, false);
  if (!blocked.ok) assert.match(blocked.error, /budget could not be verified/i);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a local reservation throw releases the video trial");
});

test("video start and status 2xx body-read timeouts record an outage instead of releasing the trial", async () => {
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  let clock = 32_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const timedOut = (async () => ({
    ok: true, status: 200, headers: new Headers({ "x-request-id": "req-timeout" }),
    json: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
  })) as unknown as typeof fetch;
  const failing = (async () => new Response("{}", { status: 503 })) as typeof fetch;
  const startKey = "owner:vid-tto:media:video";
  const startFail = () => startOwnerVideo({ prompt: "Fixture video" }, { ownerId: "vid-tto", apiKey: "k", fetchImpl: failing, circuits });
  await startFail();
  assert.equal(circuits.snapshot(startKey)?.state, "open");
  clock += 5_000;
  const started = await startOwnerVideo({ prompt: "Fixture video" }, { ownerId: "vid-tto", apiKey: "k", circuits, fetchImpl: timedOut });
  assert.equal(started.ok, false);
  assert.equal(circuits.snapshot(startKey)?.state, "open", "a video start body-read timeout must stay an outage");
  clock = Date.parse(circuits.snapshot(startKey)?.openUntil ?? "") + 1;
  const startController = new AbortController();
  const normalizedStart = (async () => ({
    ok: true, status: 200, headers: new Headers({ "x-request-id": "req-normalized" }),
    json: async () => {
      startController.abort(new DOMException("The operation timed out", "TimeoutError"));
      throw new TypeError("The operation was aborted");
    },
  })) as unknown as typeof fetch;
  const normalizedStarted = await startOwnerVideo({ prompt: "Fixture video" }, { ownerId: "vid-tto", apiKey: "k", circuits, fetchImpl: normalizedStart, signal: startController.signal });
  assert.equal(normalizedStarted.ok, false);
  assert.match(normalizedStarted.error, /timed out/i);
  assert.equal(circuits.snapshot(startKey)?.state, "open", "normalized start timeout must reopen the half-open circuit");
  clock += 5_000;
  const statusKey = "owner:vid-tto2:media:video";
  const statusFail = () => readOwnerVideo("req-12345678", { ownerId: "vid-tto2", apiKey: "k", fetchImpl: failing, circuits });
  await statusFail();
  assert.equal(circuits.snapshot(statusKey)?.state, "open");
  clock += 5_000;
  const polled = await readOwnerVideo("req-12345678", { ownerId: "vid-tto2", apiKey: "k", circuits, fetchImpl: timedOut });
  assert.equal(polled.ok, false);
  assert.equal(circuits.snapshot(statusKey)?.state, "open", "a video status body-read timeout must stay an outage");
  clock = Date.parse(circuits.snapshot(statusKey)?.openUntil ?? "") + 1;
  const statusController = new AbortController();
  const normalizedStatus = (async () => ({
    ok: true, status: 200, headers: new Headers(),
    json: async () => {
      statusController.abort(new DOMException("The operation timed out", "TimeoutError"));
      throw new TypeError("The operation was aborted");
    },
  })) as unknown as typeof fetch;
  const normalizedPoll = await readOwnerVideo("req-12345678", { ownerId: "vid-tto2", apiKey: "k", circuits, fetchImpl: normalizedStatus, signal: statusController.signal });
  assert.equal(normalizedPoll.ok, false);
  assert.match(normalizedPoll.error, /timed out/i);
  assert.equal(circuits.snapshot(statusKey)?.state, "open", "normalized status timeout must reopen the half-open circuit");
});
