import assert from "node:assert/strict";
import { describe, it, test } from "node:test";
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

describe("legacy serverFn stage leases release on local throws", () => {
  it("releases half-open TTS and STT stage leases when the admitted work throws locally", async () => {
    const { readFileSync } = await import("node:fs");
    const { runInNewContext } = await import("node:vm");
    const ts = (await import("typescript")).default;
    const source = readFileSync(new URL("../server.ts", import.meta.url), "utf8");
    const ttsFragment = source.slice(source.indexOf("export const speakText ="), source.indexOf("export const createVoiceClientSecret ="));
    const sttFragment = source.slice(source.indexOf("export const transcribeDictation ="), source.indexOf("export const refineDictationOptional ="));
    const voiceInput = await import("./voice-input.ts");

    let clock = 9_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const ttsKey = voiceStageKey("fix-owner", "tts");
    const sttKey = voiceStageKey("fix-owner", "stt");
    for (const [key, stage] of [[ttsKey, "tts"], [sttKey, "stt"]] as const) {
      const opener = admitVoiceStage(circuits, "fix-owner", stage);
      assert.equal(opener.allowed, true);
      if (opener.allowed) opener.finish({ ok: false, error: "Voice returned 503. Nothing was played." });
      assert.equal(circuits.snapshot(key)?.state, "open");
    }
    clock += 5_000;

    type Chain = { middleware: () => Chain; validator: () => Chain; handler: (fn: (input: unknown) => unknown) => (data: unknown) => unknown };
    const chain: Chain = { middleware: () => chain, validator: () => chain, handler: (fn) => (data) => fn({ data, context: { userId: "fix-owner" } }) };
    const run = (fragment: string, modules: Record<string, unknown>) => {
      const exports: Record<string, (data: unknown) => Promise<unknown>> = {};
      runInNewContext(ts.transpileModule(fragment, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, {
        exports, createServerFn: () => chain, authMiddleware: {}, allowMindRequest: async () => true, Uint8Array, require: (name: string) => modules[name],
      });
      return exports;
    };

    const ttsExports = run(ttsFragment, {
      "./voice/voice-input": voiceInput,
      "./halt.server": { haltIsOn: async () => false },
      "./voice/provider-selection.server": { resolveSelectedSpeechCredential: async () => ({ ok: true, provider: "openai" }), speakSelected: async () => { throw new Error("local speech fault"); } },
      "./voice/provider-fallback": { OPENAI_TTS_MODEL: "gpt-4o-mini-tts" },
      "./rpc-provider-request.server": { rpcOperationId: () => "op-1", rpcDispatchContext: () => ({}), runOwnerProviderRequest: async (_owner: string, _context: unknown, work: () => Promise<unknown>) => work() },
      "./integration-resilience": { sharedIntegrationCircuits: circuits },
      "./voice/stage-circuit": await import("./stage-circuit.ts"),
    });
    await assert.rejects(() => ttsExports.speakText!({ text: "hello there" }), /speech stage failed locally/i);
    assert.equal(circuits.snapshot(ttsKey)?.state, "closed", "a local throw after admission must release the half-open TTS lease");

    const sttExports = run(sttFragment, {
      "./voice/voice-input": voiceInput,
      "./halt.server": { haltIsOn: async () => false },
      "./integration-resilience": { sharedIntegrationCircuits: circuits },
      "./voice/stage-circuit": await import("./stage-circuit.ts"),
      "./voice/transcription-dispatch.server": { dispatchTranscription: async () => { throw new Error("local transcription fault"); } },
    });
    await assert.rejects(() => sttExports.transcribeDictation!({ audioBase64: Buffer.from(new Uint8Array(32).fill(5)).toString("base64"), mime: "audio/webm", provider: "openai" }), /transcription stage failed locally/i);
    assert.equal(circuits.snapshot(sttKey)?.state, "closed", "a local throw after admission must release the half-open STT lease");
  });
});

test("xAI and OpenAI transcription body deadlines count as network failures", async () => {
  const { transcribeWavBytes } = await import("./stt.ts");
  const { openAiTranscribe } = await import("./provider-fallback.ts");
  let clock = 9_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const timeoutReply = (async () => ({
    ok: true, status: 200, headers: new Headers(),
    json: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
    text: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
  })) as unknown as typeof fetch;
  const run = async (owner: string, transcribe: () => Promise<{ ok: boolean; error?: string; code?: string; status?: number; retryAfterHeader?: string | null }>) => {
    const admission = admitVoiceStage(circuits, owner, "stt");
    assert.equal(admission.allowed, true);
    if (!admission.allowed) return;
    const result = await transcribe();
    assert.equal(result.ok, false);
    assert.equal(result.code, "network_failure");
    admission.finish({ ok: result.ok, error: result.error, code: result.code, status: result.status ?? null, retryAfterHeader: result.retryAfterHeader });
    assert.equal(circuits.snapshot(voiceStageKey(owner, "stt"))?.state, "open");
  };
  await run("stt-timeout-xai", () => transcribeWavBytes({ bytes: new Uint8Array([1]), apiKey: "k", fetchImpl: timeoutReply }));
  await run("stt-timeout-openai", () => openAiTranscribe({ bytes: new Uint8Array([1]), apiKey: "k", fetchImpl: timeoutReply }));
  for (const [owner, transcribe] of [
    ["stt-timeout-xai", (signal: AbortSignal, fetchImpl: typeof fetch) => transcribeWavBytes({ bytes: new Uint8Array([1]), apiKey: "k", fetchImpl, signal })],
    ["stt-timeout-openai", (signal: AbortSignal, fetchImpl: typeof fetch) => openAiTranscribe({ bytes: new Uint8Array([1]), apiKey: "k", fetchImpl, signal })],
  ] as const) {
    const key = voiceStageKey(owner, "stt");
    clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
    const controller = new AbortController();
    const normalizedAbort = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      json: async () => {
        controller.abort(new DOMException("The operation timed out", "TimeoutError"));
        throw new TypeError("The operation was aborted");
      },
      text: async () => {
        controller.abort(new DOMException("The operation timed out", "TimeoutError"));
        throw new TypeError("The operation was aborted");
      },
    })) as unknown as typeof fetch;
    const admission = admitVoiceStage(circuits, owner, "stt");
    assert.equal(admission.allowed, true);
    if (!admission.allowed) continue;
    const result = await transcribe(controller.signal, normalizedAbort);
    assert.equal(result.ok, false);
    if (result.ok) throw new Error("Expected transcription timeout failure");
    assert.equal(result.code, "network_failure");
    admission.finish({ ok: result.ok, error: result.error, code: result.code });
    assert.equal(circuits.snapshot(key)?.state, "open", "a normalized timeout must reopen the half-open STT trial");
  }
});

test("xAI and OpenAI speech body deadlines reopen half-open TTS breakers", async () => {
  const { callXaiTts } = await import("./tts-call.ts");
  const { openAiSpeech } = await import("./provider-fallback.ts");
  let clock = 10_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const timeoutReply = (async () => ({
    ok: true, status: 200, headers: new Headers(),
    arrayBuffer: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
  })) as unknown as typeof fetch;
  for (const [owner, speak] of [
    ["tts-timeout-xai", () => callXaiTts({ text: "hello", apiKey: "k", fetchImpl: timeoutReply })],
    ["tts-timeout-openai", () => openAiSpeech({ text: "hello", apiKey: "k", fetchImpl: timeoutReply })],
  ] as const) {
    const key = voiceStageKey(owner, "tts");
    circuits.failure(key, { status: 503 });
    clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
    const admission = admitVoiceStage(circuits, owner, "tts");
    assert.equal(admission.allowed, true);
    if (!admission.allowed) continue;
    const result = await speak();
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /timed out/i);
    admission.finish({ ok: result.ok, error: result.ok ? undefined : result.error, status: result.ok ? undefined : result.status ?? null });
    assert.equal(circuits.snapshot(key)?.state, "open", "speech body timeout must reopen trial");
  }
  for (const [owner, speak] of [
    ["tts-timeout-xai", (signal: AbortSignal, fetchImpl: typeof fetch) => callXaiTts({ text: "hello", apiKey: "k", fetchImpl, signal })],
    ["tts-timeout-openai", (signal: AbortSignal, fetchImpl: typeof fetch) => openAiSpeech({ text: "hello", apiKey: "k", fetchImpl, signal })],
  ] as const) {
    const key = voiceStageKey(owner, "tts");
    clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
    const controller = new AbortController();
    const normalizedAbort = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      arrayBuffer: async () => {
        controller.abort(new DOMException("The operation timed out", "TimeoutError"));
        throw new TypeError("The operation was aborted");
      },
    })) as unknown as typeof fetch;
    const admission = admitVoiceStage(circuits, owner, "tts");
    assert.equal(admission.allowed, true);
    if (!admission.allowed) continue;
    const result = await speak(controller.signal, normalizedAbort);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /timed out/i);
    admission.finish({ ok: result.ok, error: result.ok ? undefined : result.error });
    assert.equal(circuits.snapshot(key)?.state, "open", "normalized timeout must reopen the half-open TTS trial");
  }
});
