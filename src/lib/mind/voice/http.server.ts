import { allowMindRequest } from "../limits.ts";
import { withFailureEnvelope } from "../failure-envelope.ts";
/**
 * Authenticated HTTP handlers for the Speak path.
 * POST /api/mind/voice/session — mint an ephemeral realtime client secret (value is not returned).
 * POST /api/mind/voice/stt — speech-to-text via xAI /v1/stt.
 * POST /api/mind/voice/tts — text-to-speech via xAI /v1/tts.
 * The voice key is read on the server only.
 */

import { dispatchContext, reserveDispatchAttempt, runSettledDispatch, type ReserveDispatch, type SettleDispatch } from "../dispatch-attempt.ts";
import type { MonetaryDispatchContext } from "../financial-policy.ts";
import { STT_MODEL } from "./stt.ts";
import { OPENAI_STT_MODEL, OPENAI_TTS_MODEL } from "./provider-fallback.ts";
import { decideRequestIsolation } from "../request-guard.ts";
import { sessionErrorStatus } from "../../auth/session-resolution.ts";
import { readJsonObjectBody } from "../request-body.ts";
import { mintRealtimeClientSecret } from "./client-secret.ts";
import { resolveVoiceApiKey } from "./keys.ts";
import { dispatchTranscription } from "./transcription-dispatch.server.ts";
import { voiceStageKey, type VoiceStage } from "./stage-circuit.ts";
import { resolveSelectedSpeechCredential, speakSelected } from "./provider-selection.server.ts";
import type { SelectedSpeechCredential } from "./provider-selection.ts";
import { decodeAudioBase64, validateSpeakTextInput, validateTranscribeAudioInput } from "./voice-input.ts";
import { isSpeakCode, speakFailure, voiceSecretExpired, type SpeakCode } from "./speak-failures.ts";
import { createVoiceUsageTracker, type VoiceUsageWriter } from "./usage.server.ts";

import type { CircuitRegistry } from "../integration-resilience.ts";

export type VoiceHttpDeps = {
  requireUser?: (request: Request) => Promise<string>;
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
  secretsPath?: string;
  now?: () => number;
  halted?: (userId: string) => Promise<boolean>;
  reserve?: ReserveDispatch;
  settle?: SettleDispatch;
  customCredential?: (userId: string, id: string) => Promise<SelectedSpeechCredential>;
  authorize?: (owner: string, provider: "xAI" | "OpenAI") => Promise<(ok: boolean) => Promise<void>>;
  recordUsage?: VoiceUsageWriter;
  circuits?: CircuitRegistry;
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(withFailureEnvelope(body, { subsystem: "voice", status, operationKind: "generation" })), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

function coded(code: SpeakCode, status = 200, dispatched?: false) {
  const failure = speakFailure(code);
  return json({ ok: false, code: failure.code, error: failure.message, ...(dispatched === false ? { dispatched: false } : {}) }, status);
}

async function defaultRequireUser(request: Request): Promise<string> {
  const { readBearerToken } = await import("../../auth/bearer.ts");
  const { requireUserId } = await import("../../auth/verify.server.ts");
  return requireUserId(readBearerToken(request));
}

async function gate(request: Request, deps: VoiceHttpDeps): Promise<{ ok: true; userId: string } | { ok: false; response: Response }> {
  if (request.method !== "POST") return { ok: false, response: json({ ok: false, error: "Method not allowed.", dispatched: false }, 405) };
  if (decideRequestIsolation(request) === "block") {
    return { ok: false, response: json({ ok: false, error: "Forbidden: cross-site request blocked", dispatched: false }, 403) };
  }
  try {
    const userId = await (deps.requireUser ?? defaultRequireUser)(request);
    return { ok: true, userId };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unauthorized";
    if (message === "Unauthorized") return { ok: false, response: coded("unauthenticated", 401, false) };
    const status = sessionErrorStatus(error);
    return { ok: false, response: json({ ok: false, code: status === 401 ? "unauthenticated" : "auth_unavailable", error: message, dispatched: false }, status) };
  }
}

async function haltOrLimit(userId: string, bucket: string, limit: number, deps: VoiceHttpDeps): Promise<Response | null> {
  const halted = deps.halted ?? (async (id: string) => {
    const { haltIsOn } = await import("../halt.server.ts");
    return haltIsOn(id);
  });
  if (await halted(userId)) return coded("emergency_stop", 200, false);
  if (!allowMindRequest(bucket, userId, limit)) return coded("rate_limited", 200, false);
  return null;
}

async function reserveAudio(ownerId: string, context: MonetaryDispatchContext, deps: VoiceHttpDeps) {
  const reserved = await reserveDispatchAttempt(ownerId, context, deps.reserve);
  return reserved.ok ? reserved : { ok: false as const, response: json({ ok: false, error: reserved.error, approvalId: reserved.approvalId, dispatched: false }, reserved.status) };
}

function speechContext(request: Request, body: Record<string, unknown>, selected: { provider: "xai" | "openai" | "local-vps" }, stage: "stt" | "tts", args: unknown) {
  const provider = typeof body.provider === "string" && body.provider.startsWith("custom:") ? body.provider : selected.provider;
  // The xAI TTS contract has no model parameter. A monetary policy requires a separately priced model/session contract.
  const model = stage === "stt" ? selected.provider === "xai" ? STT_MODEL : OPENAI_STT_MODEL : selected.provider === "openai" ? OPENAI_TTS_MODEL : selected.provider === "local-vps" ? "VoxCPM2" : "";
  return dispatchContext({ operationId: request.headers.get("x-mind-operation-id") || body.operationId, taskId: body.taskId ?? body.operationId, projectId: body.projectId,
    provider, model, stage, args, textOnly: false });
}

/** Injected fetch (tests) stays exempt; production routes use the shared breaker. */
async function voiceCircuits(deps: VoiceHttpDeps): Promise<CircuitRegistry | null> {
  if (deps.circuits) return deps.circuits;
  if (deps.fetchImpl) return null;
  return (await import("../integration-resilience.ts")).sharedIntegrationCircuits;
}

function voiceCircuitKey(userId: string, stage: VoiceStage): string {
  return voiceStageKey(userId, stage);
}

function pausedVoiceResponse(stage: string, retryAt: string | null): Response {
  return json({
    ok: false,
    code: "network_failure",
    error: "Voice " + stage + " is paused after repeated upstream failures. Nothing was sent. Try again explicitly after " + (retryAt ?? "the cooldown") + ".",
    dispatched: false,
  }, 200);
}

function providerOrNetwork(error: string): Response {
  if (/no speech key|not configured|no xai_api_key/i.test(error)) return coded("provider_not_configured");
  if (/returned 401|returned 403|unauthorized|incorrect api key/i.test(error)) return json({ ok: false, code: "provider_not_configured", error: "The selected speech service rejected authorization. Repair that connection or explicitly choose another service." });
  if (/returned 429/i.test(error)) return coded("rate_limited");
  if (/did not answer|could not be reached|timed out|network/i.test(error)) return coded("network_failure");
  return json({ ok: false, code: "network_failure" as const, error: speakFailure("network_failure").message });
}

export async function handleVoiceSession(request: Request, deps: VoiceHttpDeps = {}): Promise<Response> {
  const opened = await gate(request, deps);
  if (!opened.ok) return opened.response;
  const blocked = await haltOrLimit(opened.userId, "voice_secret", 20, deps);
  if (blocked) return blocked;
  if (!resolveVoiceApiKey(deps.env ?? process.env, deps.secretsPath)) return coded("provider_not_configured", 200, false);
  const context = dispatchContext({ operationId: request.headers.get("x-mind-operation-id"), provider: "xai", model: "", stage: "realtime-session", args: { expiresAfter: 300 }, textOnly: false });
  const circuits = await voiceCircuits(deps);
  const circuitKey = voiceCircuitKey(opened.userId, "session");
  if (circuits) {
    const admitted = circuits.admit(circuitKey);
    if (!admitted.allowed) return pausedVoiceResponse("realtime session", admitted.retryAt);
  }
  const reserved = await (async () => {
    try { return await reserveAudio(opened.userId, context, deps); }
    catch (error) {
      // The pre-dispatch budget guard failed locally: release the admitted lease.
      circuits?.success(circuitKey);
      throw error;
    }
  })();
  if (!reserved.ok) {
    // A refused budget means nothing was sent: release the admitted lease.
    circuits?.success(circuitKey);
    return reserved.response;
  }
  const tracker = createVoiceUsageTracker(opened.userId, { operationId: context.operationId, fetchImpl: deps.fetchImpl, record: deps.recordUsage });
  let minted: Awaited<ReturnType<typeof mintRealtimeClientSecret>>;
  try {
    minted = await runSettledDispatch(opened.userId, reserved.reservationId, async () => {
      const reply = await mintRealtimeClientSecret({ env: deps.env, fetchImpl: tracker.fetch("realtime-session"), secretsPath: deps.secretsPath });
      return tracker.error ? { ok: false as const, dispatched: false, error: tracker.error } : reply;
    }, deps.settle);
  } catch (error) {
    // A local throw after admission never reports an upstream answer: release the lease.
    circuits?.success(circuitKey);
    throw error;
  }
  // A failed usage journal means the provider was never contacted (or the
  // bookkeeping failed locally); neither is an upstream outage, so the breaker
  // must stay untouched instead of opening on a storage error.
  if (tracker.error) {
    // Local bookkeeping failure: the provider was never contacted, so release the
    // admitted trial lease instead of holding it (and never count it as an outage).
    circuits?.success(circuitKey);
    return json({ ok: false, error: tracker.error, dispatched: false }, 503);
  }
  if (!minted.ok) {
    const mintedFailure = minted as { status?: number; retryAfterHeader?: string | null };
    const mintedStatus = typeof mintedFailure.status === "number" ? mintedFailure.status : null;
    if (mintedStatus === 429 || (mintedStatus !== null && (mintedStatus >= 500 || mintedStatus === 408)) || /returned 429|returned 408|returned 5\d\d|did not answer|could not be reached|timed out|network/i.test(minted.error)) {
      circuits?.failure(circuitKey, { status: mintedStatus, retryAfterHeader: mintedStatus === 429 ? mintedFailure.retryAfterHeader ?? null : null });
    } else {
      // A non-retryable refusal or malformed 2xx secret reply means the provider
      // answered, so release any half-open trial lease.
      circuits?.success(circuitKey);
    }
    return providerOrNetwork(minted.error);
  }
  circuits?.success(circuitKey);
  if (voiceSecretExpired(minted.expiresAt, deps.now?.() ?? Date.now())) return coded("session_expired");
  return json({ ok: true, expiresAt: minted.expiresAt });
}

export async function handleVoiceStt(request: Request, deps: VoiceHttpDeps = {}): Promise<Response> {
  const opened = await gate(request, deps);
  if (!opened.ok) return opened.response;
  const blocked = await haltOrLimit(opened.userId, "speak", 8, deps);
  if (blocked) return blocked;
  const read = await readJsonObjectBody(request, 6_000_000);
  if (!read.ok) return json({ ok: false, code: "network_failure", error: read.error, dispatched: false }, read.status);
  if (read.body.freeOnly === true) return json({ ok: false, error: "Free-only mode keeps cloud transcription off.", dispatched: false });
  const parsed = validateTranscribeAudioInput(read.body);
  if (!parsed.ok) return json({ ok: false, code: "empty_transcript", error: parsed.error, dispatched: false });
  const decoded = decodeAudioBase64(parsed.audioBase64);
  if (!decoded.ok) return json({ ok: false, code: "empty_transcript", error: decoded.error, dispatched: false });
  const circuits = await voiceCircuits(deps);
  const circuitKey = voiceCircuitKey(opened.userId, "stt");
  if (circuits) {
    const admitted = circuits.admit(circuitKey);
    if (!admitted.allowed) return pausedVoiceResponse("transcription", admitted.retryAt);
  }
  let dispatched: Awaited<ReturnType<typeof dispatchTranscription>>;
  try {
    dispatched = await dispatchTranscription(opened.userId, { ...read.body, operationId: request.headers.get("x-mind-operation-id") ?? read.body.operationId },
      { ...parsed, bytes: decoded.bytes }, { allowHandy: false, deps });
  } catch (error) {
    // A local throw after admission never reports an upstream answer: release the lease.
    circuits?.success(circuitKey);
    throw error;
  }
  const { result, status } = dispatched;
  if (circuits) {
    if (result.ok) circuits.success(circuitKey);
    else if (result.code === "rate_limited" || result.code === "network_failure") {
      const sttFailure = result as { status?: number; retryAfterHeader?: string | null };
      const sttStatus = sttFailure.status ?? (result.code === "rate_limited" ? 429 : null);
      circuits.failure(circuitKey, { status: sttStatus, retryAfterHeader: sttStatus === 429 ? sttFailure.retryAfterHeader ?? null : null });
    } else {
      // Any other transcription refusal (empty transcript, bad input) is not an
      // upstream outage; release a half-open trial lease instead of leaking it.
      circuits.success(circuitKey);
    }
  }
  return json(result, status);
}

export async function handleVoiceTts(request: Request, deps: VoiceHttpDeps = {}): Promise<Response> {
  const opened = await gate(request, deps);
  if (!opened.ok) return opened.response;
  const blocked = await haltOrLimit(opened.userId, "speak", 8, deps);
  if (blocked) return blocked;
  const read = await readJsonObjectBody(request, 32_000);
  if (!read.ok) return json({ ok: false, code: "network_failure", error: read.error, dispatched: false }, read.status);
  if (read.body.freeOnly === true) return json({ ok: false, error: "Free-only mode keeps cloud speech off.", dispatched: false });
  const parsed = validateSpeakTextInput(read.body.text);
  if (!parsed.ok) return json({ ok: false, code: "chat_failed", error: parsed.error, dispatched: false });
  const env = deps.env ?? process.env;
  const voiceId = typeof read.body.voiceId === "string" ? read.body.voiceId : undefined;
  const isAuto = read.body.provider === "auto";
  const initialChoice = isAuto ? "xai" : read.body.provider;
  let selected = await resolveSelectedSpeechCredential(opened.userId, initialChoice, { env, secretsPath: deps.secretsPath, customCredential: deps.customCredential });
  if (!selected.ok && isAuto) {
    selected = await resolveSelectedSpeechCredential(opened.userId, "openai", { env, secretsPath: deps.secretsPath, customCredential: deps.customCredential });
  }
  if (!selected.ok) return json({ ok: false, code: "provider_not_configured", error: selected.error, dispatched: false });
  const context = speechContext(request, read.body, selected, "tts", { text: parsed.text, voiceId });
  const circuits = await voiceCircuits(deps);
  const circuitKey = voiceCircuitKey(opened.userId, "tts");
  if (circuits) {
    const admitted = circuits.admit(circuitKey);
    if (!admitted.allowed) return pausedVoiceResponse("speech", admitted.retryAt);
  }
  const reserved = await (async () => {
    try { return await reserveAudio(opened.userId, context, deps); }
    catch (error) {
      // The pre-dispatch budget guard failed locally: release the admitted lease.
      circuits?.success(circuitKey);
      throw error;
    }
  })();
  if (!reserved.ok) {
    // A refused budget means nothing was sent: release the admitted lease.
    circuits?.success(circuitKey);
    return reserved.response;
  }
  const tracker = createVoiceUsageTracker(opened.userId, { operationId: context.operationId, fetchImpl: deps.fetchImpl, record: deps.recordUsage });
  let spoken: { ok: true; audio: string; mime: "audio/mpeg" | "audio/wav"; provider: string } | { ok: false; provider: null; error: string; status?: number; retryAfterHeader?: string | null } | { ok: false; dispatched: false; error: string };
  let routedProvider = selected.provider;
  try {
    spoken = await runSettledDispatch(opened.userId, reserved.reservationId, async () => {
      const reply = await speakSelected({ selected, text: parsed.text, voiceId, fetchImpl: tracker.fetch("speech") });
      if (!tracker.error && !reply.ok && isAuto && (selected.provider === "xai" || selected.provider === "openai")) {
        const altChoice = selected.provider === "xai" ? "openai" : "xai";
        const altCred = await resolveSelectedSpeechCredential(opened.userId, altChoice, { env, secretsPath: deps.secretsPath, customCredential: deps.customCredential });
        if (altCred.ok) {
          const fallbackReply = await speakSelected({ selected: altCred, text: parsed.text, voiceId, fetchImpl: tracker.fetch("speech") });
          if (fallbackReply.ok) {
            routedProvider = altCred.provider;
            return fallbackReply;
          }
        }
      }
      return tracker.error ? { ok: false as const, dispatched: false, error: tracker.error } : reply;
    }, deps.settle);
  } catch (error) {
    // A local throw after admission never reports an upstream answer: release the lease.
    circuits?.success(circuitKey);
    throw error;
  }
  // A failed usage journal means the provider was never contacted (or the
  // bookkeeping failed locally); neither is an upstream outage, so the breaker
  // must stay untouched instead of opening on a storage error.
  if (tracker.error) {
    circuits?.success(circuitKey);
    return json({ ok: false, error: tracker.error, dispatched: false }, 503);
  }
  if (!spoken.ok) {
    const spokenFailure = spoken as { status?: number; retryAfterHeader?: string | null };
    const spokenStatus = typeof spokenFailure.status === "number" ? spokenFailure.status : null;
    if (spokenStatus === 429 || (spokenStatus !== null && (spokenStatus >= 500 || spokenStatus === 408)) || /returned 429|returned 408|returned 5\d\d|did not answer|could not be reached|timed out|network/i.test(spoken.error)) {
      circuits?.failure(circuitKey, { status: spokenStatus, retryAfterHeader: spokenStatus === 429 ? spokenFailure.retryAfterHeader ?? null : null });
    } else {
      circuits?.success(circuitKey);
    }
    return providerOrNetwork(spoken.error);
  }
  circuits?.success(circuitKey);
  return json({ ok: true, audio: spoken.audio, mime: spoken.mime, provider: spoken.provider, routedProvider });
}

export function speakCodeFromBody(body: unknown): SpeakCode | null {
  if (!body || typeof body !== "object" || !("code" in body)) return null;
  const code = (body as { code?: unknown }).code;
  return isSpeakCode(code) ? code : null;
}
