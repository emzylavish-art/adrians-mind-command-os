import { readBearerToken } from "../../auth/bearer.ts";
import { sessionErrorStatus } from "../../auth/session-resolution.ts";
import { haltIsOn } from "../halt.server.ts";
import { allowMindRequest } from "../limits.ts";
import { readJsonObjectBody } from "../request-body.ts";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { requireUserId } from "../../auth/verify.server.ts";
import { assertSameOrigin } from "../connectors/oauth-csrf.ts";
import { resolveXaiInferenceApiKey } from "../media/xai-key.ts";
import { resolveVoiceApiKey } from "./keys.ts";
import { recordReceipt } from "../receipts.server.ts";
import { dispatchContext, reserveDispatchAttempt, runSettledDispatch } from "../dispatch-attempt.ts";
import { directChatWithFallback, speakWithFallback, transcribeWithFallback } from "./provider-fallback.ts";
import { createVoiceUsageTracker } from "./usage.server.ts";
import { admitVoiceStage } from "./stage-circuit.ts";
import { sharedIntegrationCircuits, sharedProviderCircuits, type CircuitRegistry } from "../integration-resilience.ts";

const run = promisify(execFile);

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

async function wavFromMpeg(bytes: Uint8Array): Promise<Uint8Array> {
  const dir = await mkdtemp(join(tmpdir(), "adrian-call-"));
  try {
    const input = join(dir, "caller.mp3");
    const output = join(dir, "caller.wav");
    await writeFile(input, bytes);
    await run("ffmpeg", ["-y", "-i", input, "-ar", "16000", "-ac", "1", output], { timeout: 20_000 });
    return new Uint8Array(await readFile(output));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function handleVoiceCall(
  request: Request,
  deps: { circuits?: CircuitRegistry | null; providerCircuits?: CircuitRegistry } = {},
): Promise<Response> {
  let userId = "";
  try {
    userId = await requireUserId(readBearerToken(request));
  } catch (error) {
    const status = sessionErrorStatus(error);
    return json({ ok: false, error: status === 401 ? "Sign in is required. Nothing was spoken." : "Voice call could not verify your session." }, status);
  }
  if (request.method !== "POST") return json({ ok: false, error: "Method not allowed." }, 405);
  const origin = assertSameOrigin(request);
  if (!origin.ok) return json({ ok: false, error: origin.error }, 403);
  if (!allowMindRequest("speak_call", userId, 4)) return json({ ok: false, error: "Too many voice call checks. Wait a minute before trying again." }, 429);
  if (request.headers.get("content-type")?.includes("application/json")) {
    const parsed = await readJsonObjectBody(request, 4_096);
    if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
    if (parsed.body.freeOnly === true) return json({ ok: false, error: "Free-only mode keeps cloud voice calls off." }, 403);
  }
  const stopped = () => json({ ok: false, error: "Emergency stop is on or unavailable. Voice call stopped." }, 403);
  if (await haltIsOn(userId)) return stopped();
  const key = resolveVoiceApiKey();
  if (!key) return json({ ok: false, error: "No voice key is configured. Nothing was spoken." }, 400);
  const reserved = await reserveDispatchAttempt(
    userId,
    dispatchContext({
      operationId: request.headers.get("x-mind-operation-id"),
      provider: "xai",
      model: "grok-4.20-0309-non-reasoning",
      stage: "speak_call",
      args: { voiceId: "eve", phrase: "cedarline" },
      textOnly: false,
    }),
  );
  if (!reserved.ok) {
    return json({ ok: false, error: reserved.error, approvalId: reserved.approvalId, dispatched: false }, reserved.status);
  }
  const outcome = await runSettledDispatch(userId, reserved.reservationId, async () => {
    const circuits = deps.circuits === undefined ? sharedIntegrationCircuits : deps.circuits;
    const providerCircuits = deps.providerCircuits ?? sharedProviderCircuits;
    const usage = createVoiceUsageTracker(userId);
    let dispatched = false;
    const trackedFetch = (stage: "speech" | "transcription" | "answer") => {
      const inner = usage.fetch(stage);
      return (...args: Parameters<typeof fetch>) => {
        dispatched = true;
        return inner(...args);
      };
    };
    const speechStage = admitVoiceStage(circuits, userId, "tts");
    if (!speechStage.allowed) return { ok: false, dispatched: false, response: json({ ok: false, error: speechStage.error }, 200) };
    let caller: Awaited<ReturnType<typeof speakWithFallback>>;
    try {
      caller = await speakWithFallback({ text: "Say only the word cedarline.", voiceId: "eve", xaiKey: key, fetchImpl: trackedFetch("speech") });
    } catch (error) {
      // A local throw before an answer never reached the provider: release the lease.
      speechStage.finish({ ok: false, error: "The speech stage failed locally." });
      throw error;
    }
    speechStage.finish({ ok: caller.ok, error: caller.ok ? undefined : caller.error, status: caller.ok ? undefined : caller.status ?? null, retryAfterHeader: caller.ok ? undefined : caller.retryAfterHeader ?? null });
    if (!caller.ok) return { ok: false, dispatched, response: json({ ok: false, error: usage.error || caller.error }, usage.error ? 503 : 502) };
    let audio: Uint8Array = Buffer.from(caller.audio, "base64");
    let mime = "audio/mpeg";
    let filename = "caller.mp3";
    try {
      audio = await wavFromMpeg(audio);
      mime = "audio/wav";
      filename = "caller.wav";
    } catch {
      // The speech file can still be transcribed as mpeg when conversion is unavailable.
    }
    if (await haltIsOn(userId)) return { ok: false, dispatched, response: stopped() };
    const transcriptionStage = admitVoiceStage(circuits, userId, "stt");
    if (!transcriptionStage.allowed) return { ok: false, dispatched, response: json({ ok: false, error: transcriptionStage.error }, 200) };
    let heard: Awaited<ReturnType<typeof transcribeWithFallback>>;
    try {
      heard = await transcribeWithFallback({ bytes: audio, xaiKey: key, filename, mime, fetchImpl: trackedFetch("transcription") });
    } catch (error) {
      transcriptionStage.finish({ ok: false, error: "The transcription stage failed locally." });
      throw error;
    }
    transcriptionStage.finish({ ok: heard.ok, error: heard.ok ? undefined : heard.error, code: heard.ok ? undefined : heard.code, status: heard.ok ? undefined : heard.status ?? null, retryAfterHeader: heard.ok ? undefined : heard.retryAfterHeader ?? null });
    if (!heard.ok) return { ok: false, dispatched, response: json({ ok: false, error: usage.error || heard.error }, usage.error ? 503 : 502) };
    const chatKey = resolveXaiInferenceApiKey() || key;
    if (await haltIsOn(userId)) return { ok: false, dispatched, response: stopped() };
    // The answer turn is a model provider dispatch, not a voice stage: gate it on
    // the same owner xAI provider breaker used by chat turns.
    const answerKey = "owner:" + userId + ":grok";
    const answerAdmitted = providerCircuits.admit(answerKey);
    if (!answerAdmitted.allowed) {
      return { ok: false, dispatched, response: json({ ok: false, error: "The answer model is paused after repeated upstream failures. Nothing was sent. Try again explicitly after " + (answerAdmitted.retryAt ?? "the cooldown") + ".", heard: heard.text }, 200) };
    }
    let chat: Awaited<ReturnType<typeof directChatWithFallback>>;
    try {
      chat = await directChatWithFallback({
        xaiKey: chatKey,
        fetchImpl: trackedFetch("answer"),
        xaiModel: "grok-4.20-0309-non-reasoning",
        messages: [
          { role: "system", content: "Reply with only the single word the caller asked you to say. No punctuation." },
          { role: "user", content: heard.text },
        ],
      });
    } catch (error) {
      // A local throw after admission is not an upstream outage: release the lease.
      providerCircuits.success(answerKey);
      throw error;
    }
    if (chat.ok) providerCircuits.success(answerKey);
    else if (/did not answer|returned 429|returned 408|returned 5\d\d|timed out|network/i.test(chat.error)) {
      const chatStatus = chat.status ?? (/returned 429/.test(chat.error) ? 429 : null);
      providerCircuits.failure(answerKey, { status: chatStatus, retryAfterHeader: chatStatus === 429 ? chat.retryAfterHeader ?? null : null });
    } else {
      // A non-retryable model refusal (401/403/404/422), an empty 2xx reply or an
      // unreadable 2xx body means the model answered or the request was wrong, so
      // release any half-open trial lease instead of blocking the next caller.
      providerCircuits.success(answerKey);
    }
    if (!chat.ok) return { ok: false, dispatched, response: json({ ok: false, error: usage.error || chat.error, heard: heard.text }, usage.error ? 503 : 502) };
    const reply = chat.text.replace(/[^A-Za-z0-9-]/g, "").slice(0, 40) || chat.text.slice(0, 40);
    if (await haltIsOn(userId)) return { ok: false, dispatched, response: stopped() };
    const replyStage = admitVoiceStage(circuits, userId, "tts");
    if (!replyStage.allowed) return { ok: false, dispatched, response: json({ ok: false, error: replyStage.error, heard: heard.text, reply }, 200) };
    let spoken: Awaited<ReturnType<typeof speakWithFallback>>;
    try {
      spoken = await speakWithFallback({ text: reply, voiceId: "eve", xaiKey: key, fetchImpl: trackedFetch("speech") });
    } catch (error) {
      replyStage.finish({ ok: false, error: "The speech stage failed locally." });
      throw error;
    }
    replyStage.finish({ ok: spoken.ok, error: spoken.ok ? undefined : spoken.error, status: spoken.ok ? undefined : spoken.status ?? null, retryAfterHeader: spoken.ok ? undefined : spoken.retryAfterHeader ?? null });
    if (!spoken.ok) return { ok: false, dispatched, response: json({ ok: false, error: usage.error || spoken.error, heard: heard.text, reply }, usage.error ? 503 : 502) };
    await recordReceipt(userId, { state: "EXECUTED", action: "speak-call", detail: `Heard and spoke a reply. Provider ${spoken.provider}.` });
    return { ok: true, dispatched, response: json({ ok: true, heard: heard.text, reply, audio: spoken.audio, mime: spoken.mime, provider: spoken.provider }) };
  });
  return outcome.response;
}
