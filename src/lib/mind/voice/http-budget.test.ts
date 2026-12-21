import assert from "node:assert/strict";
import { test } from "node:test";
import { handleVoiceSession, handleVoiceStt, handleVoiceTts, type VoiceHttpDeps } from "./http.server.ts";
import { resetMindRateLimitsForTests } from "../limits.ts";

const request = (body: Record<string, unknown>) => new Request("http://fixture.test/api/mind/voice", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const audio = Buffer.alloc(40).toString("base64");
test("STT and TTS enforce the account dispatch budget before the exact selected adapter", async () => {
  resetMindRateLimitsForTests();
  for (const kind of ["stt", "tts"] as const) {
    const handler = kind === "stt" ? handleVoiceStt : handleVoiceTts;
    const body = kind === "stt" ? { provider: "openai", audioBase64: audio, mime: "audio/wav" } : { provider: "openai", text: "Fixture reply" };
    let reserves = 0, sends = 0;
    const deps: VoiceHttpDeps = { recordUsage: async () => {}, authorize: async () => async () => {}, requireUser: async () => `fixture-${kind}`, halted: async () => false, env: { OPENAI_API_KEY: "synthetic-key" }, reserve: async owner => { assert.equal(owner, `fixture-${kind}`); reserves++; return { ok: false, error: "Fixture budget exhausted", status: 429 }; }, fetchImpl: async () => { sends++; return Response.json({ text: "unexpected" }); } };
    const blocked = await handler(request(body), deps);
    assert.equal(blocked.status, 429); assert.equal(reserves, 1); assert.equal(sends, 0);
    assert.equal((await blocked.json()).dispatched, false);
    const result = await handler(request(body), { ...deps, reserve: async () => { reserves++; return { ok: true }; }, fetchImpl: async url => {
      sends++; assert.match(String(url), /^https:\/\/api\.openai\.com\/v1\/audio\//);
      return kind === "stt" ? Response.json({ text: "Fixture transcript" }) : new Response(new Uint8Array(64), { headers: { "content-type": "audio/mpeg" } });
    } });
    const output = await result.json(); assert.equal(output.ok, true); assert.equal(output.provider, "OpenAI"); assert.equal(reserves, 2); assert.equal(sends, 1);
  }
});

test("invalid input, missing selected credential and free-only requests consume no dispatch reservation", async () => {
  resetMindRateLimitsForTests(); let reserves = 0, sends = 0;
  const deps: VoiceHttpDeps = { recordUsage: async () => {}, authorize: async () => async () => {}, requireUser: async () => "fixture-invalid", halted: async () => false, env: {}, reserve: async () => { reserves++; return { ok: true }; }, fetchImpl: async () => { sends++; return new Response(); } };
  for (const body of [{ provider: "openai", text: "" }, { provider: "openai", text: "Fixture" }, { provider: "openai", text: "Fixture", freeOnly: true }]) {
    const result = await (await handleVoiceTts(request(body), deps)).json();
    assert.equal(result.ok, false); assert.equal(result.dispatched, false);
  }
  assert.equal(reserves, 0); assert.equal(sends, 0);
});

test("speech gates explicitly distinguish known-unsent requests from failed provider outcomes", async () => {
  resetMindRateLimitsForTests(); let sends = 0;
  const deps: VoiceHttpDeps = { recordUsage: async () => {}, authorize: async () => async () => {}, requireUser: async () => "receipt-owner", halted: async () => false, env: { OPENAI_API_KEY: "synthetic-key" }, reserve: async () => ({ ok: true }), fetchImpl: async () => { sends++; return Response.json({ error: { message: "synthetic rejection" } }, { status: 503 }); } };
  const valid = { provider: "openai", audioBase64: audio, mime: "audio/wav" };
  for (const [incoming, overrides] of [
    [new Request("http://fixture.test/api/mind/voice"), {}],
    [new Request("http://fixture.test/api/mind/voice", { method: "POST", headers: { "sec-fetch-site": "cross-site" } }), {}],
    [request(valid), { requireUser: async () => { throw new Error("Unauthorized"); } }],
    [request(valid), { halted: async () => true }],
    [request({ ...valid, audioBase64: "invalid base64" }), {}],
    [request(valid), { env: {} }],
    [request({ ...valid, freeOnly: true }), {}],
  ] as [Request, Partial<VoiceHttpDeps>][]) {
    const result = await (await handleVoiceStt(incoming, { ...deps, ...overrides })).json();
    assert.equal(result.ok, false); assert.equal(result.dispatched, false);
  }
  assert.equal(sends, 0);
  const approvalId = "a".repeat(64);
  const pending = await (await handleVoiceStt(request(valid), { ...deps, reserve: async () => ({ ok: false, error: "Review exact audio", status: 409, approvalId }) })).json();
  assert.equal(pending.approvalId, approvalId); assert.equal(pending.dispatched, false); assert.equal(sends, 0);
  const failed = await (await handleVoiceStt(request(valid), deps)).json();
  assert.equal(failed.ok, false); assert.equal(failed.dispatched, undefined); assert.equal(sends, 1);
});

test("realtime session mint respects the same owner dispatch budget and does not expose a secret", async () => {
  resetMindRateLimitsForTests(); let sends = 0;
  const deps: VoiceHttpDeps = { recordUsage: async () => {}, authorize: async () => async () => {}, requireUser: async () => "fixture-live", halted: async () => false, env: { XAI_API_KEY: "synthetic-key" }, reserve: async () => ({ ok: false, error: "Fixture budget exhausted", status: 429 }), fetchImpl: async () => { sends++; return Response.json({ value: "synthetic-ephemeral", expires_at: Math.floor(Date.now() / 1000) + 300 }); } };
  assert.equal((await handleVoiceSession(request({}), deps)).status, 429); assert.equal(sends, 0);
  const result = await handleVoiceSession(request({}), { ...deps, reserve: async () => ({ ok: true }) });
  const output = await result.json(); assert.equal(output.ok, true); assert.equal(output.value, undefined); assert.equal(sends, 1);
});

test("speech reservations bind the selected connection, explicit operation and actual dispatched model", async () => {
  resetMindRateLimitsForTests();
  const custom = "custom:11111111-1111-4111-8111-111111111111";
  const receipts: import("../financial-policy.ts").MonetarySettlement[] = [];
  const result = await handleVoiceStt(request({ provider: custom, operationId: "voice-operation", taskId: "voice-turn", audioBase64: audio, mime: "audio/wav" }), {
    recordUsage: async () => {}, authorize: async () => async () => {}, requireUser: async () => "voice-owner", halted: async () => false,
    customCredential: async () => ({ ok: true, provider: "openai", key: "synthetic-key" }),
    reserve: async (owner, context) => { assert.equal(owner, "voice-owner"); assert.equal(context.provider, custom); assert.equal(context.model, "gpt-4o-mini-transcribe"); assert.equal(context.operationId, "voice-operation:stt"); assert.equal(context.taskId, "voice-turn"); assert.equal(context.textOnly, false); assert.equal(JSON.stringify(context).includes(audio), false); return { ok: true, reservationId: "speech-reservation" }; },
    settle: async (_owner, id, receipt) => { assert.equal(id, "speech-reservation"); receipts.push(receipt); },
    fetchImpl: async () => Response.json({ text: "Fixture transcript" }),
  });
  assert.equal((await result.json()).ok, true);
  assert.deepEqual(receipts, [{ outcome: "completed" }]);
});

test("model-less xAI TTS and realtime contracts remain unknown to monetary pricing", async () => {
  resetMindRateLimitsForTests(); let sends = 0;
  const deps: VoiceHttpDeps = {
    recordUsage: async () => {}, authorize: async () => async () => {}, requireUser: async () => "model-less", halted: async () => false, env: { XAI_API_KEY: "synthetic-key" },
    reserve: async (_owner, context) => { assert.equal(context.provider, "xai"); assert.equal(context.model, ""); assert.equal(context.textOnly, false); return { ok: false, error: "Explicit priced contract required", status: 402 }; },
    fetchImpl: async () => { sends++; return new Response(); },
  };
  assert.equal((await handleVoiceTts(request({ provider: "xai", text: "Fixture", operationId: "voice-tts" }), deps)).status, 402);
  assert.equal((await handleVoiceSession(request({}), deps)).status, 402);
  assert.equal(sends, 0);
});

test("pauses voice speech after repeated upstream failures and makes no request while open", async () => {
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  resetMindRateLimitsForTests();
  let clock = 1_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
  const key = "owner:voice-circuit:voice:tts";
  let sends = 0;
  let fail = true;
  const deps: VoiceHttpDeps = {
    recordUsage: async () => {}, authorize: async () => async () => {}, requireUser: async () => "voice-circuit", halted: async () => false,
    env: { OPENAI_API_KEY: "synthetic-key" }, reserve: async () => ({ ok: true }), circuits,
    fetchImpl: (async () => {
      sends++;
      if (fail) return Response.json({ error: { message: "synthetic outage" } }, { status: 503 });
      return new Response(new Uint8Array(64), { headers: { "content-type": "audio/mpeg" } });
    }) as typeof fetch,
  };
  const body = { provider: "openai", text: "Fixture reply" };

  for (let attempt = 0; attempt < 2; attempt++) {
    const failed = await (await handleVoiceTts(request(body), deps)).json();
    assert.equal(failed.ok, false);
  }
  assert.equal(circuits.snapshot(key)?.state, "open");
  const sendsBeforePause = sends;
  const paused = await (await handleVoiceTts(request(body), deps)).json();
  assert.equal(paused.ok, false);
  assert.equal(paused.dispatched, false);
  assert.match(paused.error, /paused after repeated upstream failures/);
  assert.equal(sends, sendsBeforePause, "an open circuit sends no request");

  clock += 6_000;
  fail = false;
  const recovered = await (await handleVoiceTts(request(body), deps)).json();
  assert.equal(recovered.ok, true);
  assert.equal(circuits.snapshot(key)?.state, "closed");
});

test("a local usage-ledger failure does not open the provider breaker", async () => {
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  resetMindRateLimitsForTests();
  const circuits = new CircuitRegistry({ now: () => 1_000_000, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:voice-ledger:voice:tts";
  let sends = 0;
  const deps: VoiceHttpDeps = {
    recordUsage: async () => { throw new Error("ledger down"); },
    authorize: async () => async () => {}, requireUser: async () => "voice-ledger", halted: async () => false,
    env: { OPENAI_API_KEY: "synthetic-key" }, reserve: async () => ({ ok: true }), circuits,
    fetchImpl: (async () => { sends++; return new Response(new Uint8Array(64), { headers: { "content-type": "audio/mpeg" } }); }) as typeof fetch,
  };
  const reply = await (await handleVoiceTts(request({ provider: "openai", text: "Fixture reply" }), deps)).json();
  assert.equal(reply.ok, false);
  assert.equal(reply.dispatched, false);
  assert.equal(sends, 0, "the provider was never contacted");
  assert.equal(circuits.snapshot(key)?.state, "closed", "a local storage error must not trip the provider breaker");
});

test("a non-retryable speech refusal and an empty transcription each release a half-open voice trial", async () => {
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  resetMindRateLimitsForTests();
  let clock = 7_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:voice-trial:voice:tts";
  let mode: "outage" | "refused" = "outage";
  let sends = 0;
  const deps: VoiceHttpDeps = {
    recordUsage: async () => {}, authorize: async () => async () => {}, requireUser: async () => "voice-trial", halted: async () => false,
    env: { OPENAI_API_KEY: "synthetic-key" }, reserve: async () => ({ ok: true }), circuits,
    fetchImpl: (async () => {
      sends++;
      if (mode === "outage") return Response.json({ error: { message: "synthetic outage" } }, { status: 503 });
      return Response.json({ error: { message: "bad voice id", type: "invalid_request_error" } }, { status: 404 });
    }) as typeof fetch,
  };
  const body = { provider: "openai", text: "Fixture reply" };
  assert.equal((await (await handleVoiceTts(request(body), deps)).json()).ok, false);
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 6_000;
  mode = "refused";
  assert.equal((await (await handleVoiceTts(request(body), deps)).json()).ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a 404 refusal is an answer, not an outage");
  assert.equal(sends, 2);

  // Transcription: a validation-style refusal (not rate_limited/network_failure) releases the lease.
  const sttKey = "owner:voice-trial:voice:stt";
  circuits.failure(sttKey, { status: 503 });
  clock += 6_000;
  const sttDeps: VoiceHttpDeps = {
    recordUsage: async () => {}, authorize: async () => async () => {}, requireUser: async () => "voice-trial", halted: async () => false,
    env: { OPENAI_API_KEY: "synthetic-key" }, reserve: async () => ({ ok: true }), circuits,
    fetchImpl: (async () => Response.json({ text: "" }, { status: 200 })) as typeof fetch,
  };
  const sttReply = await (await handleVoiceStt(request({ provider: "openai", audioBase64: audio, mime: "audio/wav" }), sttDeps)).json();
  assert.equal(sttReply.ok, false, JSON.stringify(sttReply));
  assert.equal(circuits.snapshot(sttKey)?.state, "closed", "an empty transcript is not an outage");
});

test("a local usage-ledger failure after admission releases a half-open voice trial", async () => {
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  resetMindRateLimitsForTests();
  for (const kind of ["tts", "session"] as const) {
    const key = `owner:voice-ledger-${kind}:voice:${kind === "tts" ? "tts" : "session"}`;
    let clock = 8_000_000 + (kind === "tts" ? 0 : 100_000);
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    circuits.failure(key, { status: 503 });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    const deps: VoiceHttpDeps = {
      recordUsage: async () => { throw new Error("ledger down"); },
      authorize: async () => async () => {}, requireUser: async () => `voice-ledger-${kind}`, halted: async () => false,
      env: { OPENAI_API_KEY: "synthetic-key", XAI_API_KEY: "synthetic-key" }, reserve: async () => ({ ok: true }), circuits,
      fetchImpl: (async () => { throw new Error("provider must not be contacted"); }) as typeof fetch,
    };
    const body = kind === "tts" ? { provider: "openai", text: "Fixture reply" } : { freeOnly: false };
    const handler = kind === "tts" ? handleVoiceTts : handleVoiceSession;
    const reply = await (await handler(request(body), deps)).json();
    assert.equal(reply.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "closed", `${kind}: a local ledger failure must release the trial lease`);
  }
});

test("a local throw after the realtime session admission releases the half-open trial", async () => {
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  resetMindRateLimitsForTests();
  let clock = 9_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:voice-session-throw:voice:session";
  circuits.failure(key, { status: 503 });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  let okReads = 0;
  const deps: VoiceHttpDeps = {
    recordUsage: async () => {}, authorize: async () => async () => {}, requireUser: async () => "voice-session-throw", halted: async () => false,
    env: { XAI_VOICE_API_KEY: "synthetic-key" }, reserve: async () => ({ ok: true }), circuits, secretsPath: "/dev/null",
    // A local fault while reading the transport result (after the response is
    // returned, before any status is classified) propagates out of the admitted
    // section.
    fetchImpl: (async () => ({
      status: 200,
      headers: { get: () => null },
      get ok(): boolean { okReads += 1; if (okReads === 1) return true; throw new Error("local transport result failure"); },
      json: async () => ({ value: "v", expires_at: 1 }),
    })) as unknown as typeof fetch,
  };
  let threw = false;
  try {
    await handleVoiceSession(request({ freeOnly: false }), deps);
  } catch {
    threw = true;
  }
  assert.equal(threw, true, "the local throw is still surfaced");
  assert.equal(circuits.snapshot(key)?.state, "closed", "a local throw after admission must release the trial lease");
});

test("a paused voice breaker takes no budget reservation for speech or realtime sessions", async () => {
  const { CircuitRegistry } = await import("../integration-resilience.ts");
  resetMindRateLimitsForTests();
  const circuits = new CircuitRegistry({ now: () => 1_000_000, failureThreshold: 1, cooldownMs: 5_000 });
  let reserves = 0, sends = 0;
  const owner = "voice-paused-budget";
  for (const stage of ["tts", "session"] as const) circuits.failure(`owner:${owner}:voice:${stage}`, { status: 503 });
  const deps: VoiceHttpDeps = {
    recordUsage: async () => {}, authorize: async () => async () => {}, requireUser: async () => owner, halted: async () => false,
    env: { XAI_API_KEY: "synthetic-key", OPENAI_API_KEY: "synthetic-key" }, circuits,
    reserve: async () => { reserves++; return { ok: true, reservationId: "paused-reservation" }; },
    fetchImpl: async () => { sends++; return new Response(new Uint8Array(64), { headers: { "content-type": "audio/mpeg" } }); },
  };
  const speech = await (await handleVoiceTts(request({ provider: "openai", text: "Fixture reply" }), deps)).json();
  assert.equal(speech.ok, false);
  assert.equal(speech.dispatched, false);
  assert.match(speech.error, /paused after repeated upstream failures/);
  const minted = await (await handleVoiceSession(request({}), deps)).json();
  assert.equal(minted.ok, false);
  assert.equal(minted.dispatched, false);
  assert.match(minted.error, /paused after repeated upstream failures/);
  assert.equal(reserves, 0, "an open breaker must not take a budget reservation");
  assert.equal(sends, 0, "an open breaker must send nothing");
});
