import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CircuitRegistry } from "../integration-resilience.ts";
import { admitVoiceStage, voiceStageKey, voiceStagePausedMessage } from "./stage-circuit.ts";

describe("voice stage circuit", () => {
  it("admits anonymous calls when no registry is supplied", () => {
    const admission = admitVoiceStage(null, "owner-x", "tts");
    assert.equal(admission.allowed, true);
    if (admission.allowed) admission.finish({ ok: false, error: "anything" });
  });

  it("pauses a stage after repeated upstream failures and closes on success", () => {
    let clock = 1_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    const key = voiceStageKey("owner-s", "stt");
    for (let attempt = 0; attempt < 2; attempt++) {
      const admission = admitVoiceStage(circuits, "owner-s", "stt");
      assert.equal(admission.allowed, true);
      if (admission.allowed) admission.finish({ ok: false, error: "Voice returned 503. Nothing was played." });
    }
    assert.equal(circuits.snapshot(key)?.state, "open");
    const paused = admitVoiceStage(circuits, "owner-s", "stt");
    assert.equal(paused.allowed, false);
    if (!paused.allowed) assert.equal(paused.error, voiceStagePausedMessage("stt", paused.retryAt));
    if (!paused.allowed) assert.match(paused.error, /paused after repeated upstream failures/);
    clock += 6_000;
    const trial = admitVoiceStage(circuits, "owner-s", "stt");
    assert.equal(trial.allowed, true);
    if (trial.allowed) trial.finish({ ok: true });
    assert.equal(circuits.snapshot(key)?.state, "closed");
  });

  it("does not count a validation, key-missing or auth refusal as an upstream failure", () => {
    const circuits = new CircuitRegistry({ now: () => 0, failureThreshold: 1 });
    for (const refusal of [
      { ok: false, error: "Nothing to read." },
      { ok: false, error: "No speech key is configured. Nothing was played." },
      { ok: false, error: "Voice returned 401. Nothing was played." },
    ]) {
      const admission = admitVoiceStage(circuits, "owner-r", "tts");
      assert.equal(admission.allowed, true);
      if (admission.allowed) admission.finish(refusal);
    }
    assert.equal(circuits.snapshot(voiceStageKey("owner-r", "tts"))?.state, "closed");
  });

  it("counts a rate_limited or network_failure transcription code", () => {
    const circuits = new CircuitRegistry({ now: () => 0, failureThreshold: 2 });
    for (const code of ["rate_limited", "network_failure"]) {
      const admission = admitVoiceStage(circuits, "owner-c", "stt");
      if (admission.allowed) admission.finish({ ok: false, error: "upstream", code });
    }
    assert.equal(circuits.snapshot(voiceStageKey("owner-c", "stt"))?.state, "open");
  });
});

describe("voice stage circuit status and Retry-After fidelity", () => {
  it("records the real 429 status and forwards Retry-After to openUntil", () => {
    const clock = 1_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 600_000 });
    const admission = admitVoiceStage(circuits, "owner-ra", "tts");
    assert.equal(admission.allowed, true);
    if (admission.allowed) admission.finish({ ok: false, error: "Voice returned 429. Nothing was played.", status: 429, retryAfterHeader: "120" });
    const snapshot = circuits.snapshot(voiceStageKey("owner-ra", "tts"));
    assert.equal(snapshot?.state, "open");
    assert.equal(snapshot?.openUntil, new Date(clock + 120_000).toISOString());
  });

  it("recovers a 503 status from the error text when the caller passes no status", () => {
    const circuits = new CircuitRegistry({ now: () => 0, failureThreshold: 1, cooldownMs: 5_000 });
    const admission = admitVoiceStage(circuits, "owner-text", "stt");
    if (admission.allowed) admission.finish({ ok: false, error: "Speech-to-text returned 503. Nothing was transcribed." });
    const snapshot = circuits.snapshot(voiceStageKey("owner-text", "stt"));
    assert.equal(snapshot?.state, "open");
    assert.notEqual(snapshot?.openUntil, null);
  });

  it("treats a rate_limited code without status as a 429 and ignores Retry-After for non-429", () => {
    const clock = 1_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 600_000 });
    const first = admitVoiceStage(circuits, "owner-code", "stt");
    if (first.allowed) first.finish({ ok: false, error: "upstream", code: "rate_limited", retryAfterHeader: "90" });
    assert.equal(circuits.snapshot(voiceStageKey("owner-code", "stt"))?.openUntil, new Date(clock + 90_000).toISOString());
    const other = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 600_000 });
    const second = admitVoiceStage(other, "owner-503", "tts");
    if (second.allowed) second.finish({ ok: false, error: "Voice returned 503. Nothing was played.", status: 503, retryAfterHeader: "90" });
    assert.equal(other.snapshot(voiceStageKey("owner-503", "tts"))?.openUntil, new Date(clock + 5_000).toISOString());
  });
});

describe("voice HTTP route breaker records status and Retry-After", () => {
  it("reads the provider status on the session, speech and transcription routes", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("./http.server.ts", import.meta.url), "utf8");
    assert.match(source, /retryAfterHeader: mintedStatus === 429/);
    assert.match(source, /retryAfterHeader: spokenStatus === 429/);
    assert.match(source, /retryAfterHeader: sttStatus === 429/);
    const secret = readFileSync(new URL("./client-secret.ts", import.meta.url), "utf8");
    assert.match(secret, /retryAfterHeader: response\.status === 429/);
  });
});

describe("stage circuit upstream text parsing", () => {
  it("recognizes an HTTP 5xx form and recovers the concrete status", async () => {
    const { CircuitRegistry } = await import("../integration-resilience.ts");
    const { admitVoiceStage } = await import("./stage-circuit.ts");
    const clock = 5_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const stage = admitVoiceStage(circuits, "text-owner", "tts");
    assert.equal(stage.allowed, true);
    if (!stage.allowed) return;
    stage.finish({ ok: false, error: "The server returned HTTP 503. Nothing was played." });
    assert.equal(circuits.snapshot("owner:text-owner:voice:tts")?.state, "open");
  });
});

describe("voice stage half-open trial resolution", () => {
  it("closes a half-open stage breaker when a trial ends in a validation refusal", () => {
    let clock = 8_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = voiceStageKey("owner-trial", "tts");
    const failing = admitVoiceStage(circuits, "owner-trial", "tts");
    if (failing.allowed) failing.finish({ ok: false, error: "Voice returned 503. Nothing was played." });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    const trial = admitVoiceStage(circuits, "owner-trial", "tts");
    assert.equal(trial.allowed, true);
    if (trial.allowed) trial.finish({ ok: false, error: "No speech key is configured. Nothing was played." });
    assert.notEqual(circuits.snapshot(key)?.state, "half_open", "a refused trial must not hold the lease");
    assert.equal(circuits.snapshot(key)?.state, "closed");
    assert.equal(admitVoiceStage(circuits, "owner-trial", "tts").allowed, true);
  });
});

describe("openai transcription stage trial resolution", () => {
  it("closes a half-open STT trial on a 2xx unreadable body and a 422 refusal", async () => {
    const { openAiTranscribe } = await import("./provider-fallback.ts");
    let clock = 7_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const run = async (reply: typeof fetch) => {
      const admission = admitVoiceStage(circuits, "owner-o", "stt");
      assert.equal(admission.allowed, true);
      if (!admission.allowed) return;
      const result = await openAiTranscribe({ bytes: new Uint8Array([1, 2, 3]), apiKey: "k", fetchImpl: reply });
      admission.finish({ ok: result.ok, error: result.ok ? undefined : result.error, code: result.ok ? undefined : result.code, status: result.ok ? undefined : result.status ?? null });
    };
    await run((async () => new Response("upstream down", { status: 503 })) as unknown as typeof fetch);
    assert.equal(circuits.snapshot(voiceStageKey("owner-o", "stt"))?.state, "open");
    clock += 5_000;
    await run((async () => new Response("not json", { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch);
    assert.equal(circuits.snapshot(voiceStageKey("owner-o", "stt"))?.state, "closed", "a 2xx whose body is unreadable is not an outage");
    await run((async () => new Response("upstream down", { status: 503 })) as unknown as typeof fetch);
    assert.equal(circuits.snapshot(voiceStageKey("owner-o", "stt"))?.state, "open");
    clock += 5_000;
    await run((async () => new Response("bad audio", { status: 422 })) as unknown as typeof fetch);
    assert.equal(circuits.snapshot(voiceStageKey("owner-o", "stt"))?.state, "closed", "a 422 refusal is a live answer");
  });
});

describe("xai voice body-read trial resolution", () => {
  it("closes half-open TTS and STT trials when a 2xx body breaks mid-read", async () => {
    const { callXaiTts } = await import("./tts-call.ts");
    const { transcribeWavBytes } = await import("./stt.ts");
    let clock = 8_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const broken = (async () => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1, 2, 3])); c.error(new TypeError("body stream terminated")); } }), { status: 200, headers: { "content-type": "audio/mpeg" } })) as unknown as typeof fetch;
    const down = (async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
    const runTts = async (reply: typeof fetch) => {
      const admission = admitVoiceStage(circuits, "owner-t", "tts");
      assert.equal(admission.allowed, true);
      if (!admission.allowed) return;
      const result = await callXaiTts({ text: "hello", apiKey: "k", fetchImpl: reply });
      admission.finish({ ok: result.ok, error: result.ok ? undefined : result.error, status: result.ok ? undefined : result.status ?? null });
    };
    await runTts(down);
    assert.equal(circuits.snapshot(voiceStageKey("owner-t", "tts"))?.state, "open");
    clock += 5_000;
    await runTts(broken);
    assert.equal(circuits.snapshot(voiceStageKey("owner-t", "tts"))?.state, "closed", "a broken 2xx TTS body is not an outage");

    const runStt = async (reply: typeof fetch) => {
      const admission = admitVoiceStage(circuits, "owner-s2", "stt");
      assert.equal(admission.allowed, true);
      if (!admission.allowed) return;
      const result = await transcribeWavBytes({ bytes: new Uint8Array([1, 2, 3]), apiKey: "k", fetchImpl: reply });
      admission.finish({ ok: result.ok, error: result.ok ? undefined : result.error, code: result.ok ? undefined : result.code, status: result.ok ? undefined : result.status ?? null });
    };
    await runStt(down);
    assert.equal(circuits.snapshot(voiceStageKey("owner-s2", "stt"))?.state, "open");
    clock += 5_000;
    await runStt(broken);
    assert.equal(circuits.snapshot(voiceStageKey("owner-s2", "stt"))?.state, "closed", "a broken 2xx STT body is not an outage");
  });
});
