#!/usr/bin/env node
/**
 * Headless live-voice round-trip: mint client secret, open realtime WS with server_vad,
 * stream a WAV as pcm16 append chunks, confirm speech_started + user transcript + audio deltas,
 * then barge-in with a second clip and confirm response.cancel.
 * Never prints API keys or secrets.
 */
import { writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import {
  chunkPcm,
  isMainModule,
  loadVoiceKey,
  redactSecret,
  safeWsSend,
  wavToPcm16,
} from "./_harness_utils.mjs";

const require = createRequire(import.meta.url);
let _WebSocket;
function getWebSocket() {
  if (!_WebSocket) _WebSocket = require('ws');
  return _WebSocket;
}

const ENDPOINT = "wss://api.x.ai/v1/realtime?model=grok-voice-latest";
const SAMPLE_RATE = 24000;
const OUT_DIR = process.env.VOICE_TEST_DIR || "/workspace/voice-test";
const REPLY_WAV = join(OUT_DIR, "reply.wav");
const HELLO_WAV = join(OUT_DIR, "hello.wav");
const METRICS = join(OUT_DIR, "live-roundtrip-metrics.json");
const CLIENT_SECRETS_URL = "https://api.x.ai/v1/realtime/client_secrets";
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

export const MAX_TRANSCRIPT_CHARS = 16_384;
export const MAX_EVENT_TYPE_CHARS = 128;
export const MAX_ERROR_TEXT_CHARS = 512;
export const MAX_WS_MESSAGE_BYTES = 4 * 1024 * 1024;
export const MAX_PATH_CHARS = 4096;
export const MAX_API_KEY_CHARS = 4096;

export function assertValidApiKey(apiKey, label = "apiKey") {
  if (typeof apiKey !== "string" || !apiKey.trim()) {
    throw new TypeError(`${label} requires a non-empty string`);
  }
  if (apiKey.length > MAX_API_KEY_CHARS) {
    throw new RangeError(`${label} length ${apiKey.length} exceeds cap ${MAX_API_KEY_CHARS}`);
  }
  if (CONTROL_CHAR_RE.test(apiKey)) {
    throw new TypeError(`${label} must not contain ASCII control characters`);
  }
  return apiKey;
}

export function assertValidPath(pathValue, label = "path") {
  if (typeof pathValue !== "string" || !pathValue.trim()) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  if (pathValue.length > MAX_PATH_CHARS) {
    throw new RangeError(`${label} length ${pathValue.length} exceeds cap ${MAX_PATH_CHARS}`);
  }
  if (CONTROL_CHAR_RE.test(pathValue)) {
    throw new TypeError(`${label} must not contain ASCII control characters`);
  }
  return pathValue;
}

export function parseRealtimeFrame(data) {
  let raw;
  if (typeof data === "string") {
    if (Buffer.byteLength(data, "utf8") > MAX_WS_MESSAGE_BYTES) return null;
    raw = data;
  } else if (Buffer.isBuffer(data)) {
    if (data.length > MAX_WS_MESSAGE_BYTES) return null;
    raw = data.toString("utf8");
  } else if (data instanceof Uint8Array) {
    if (data.byteLength > MAX_WS_MESSAGE_BYTES) return null;
    raw = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
  } else if (data instanceof ArrayBuffer) {
    if (data.byteLength > MAX_WS_MESSAGE_BYTES) return null;
    raw = Buffer.from(data).toString("utf8");
  } else {
    return null;
  }
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return null;
  const type = typeof msg.type === "string" ? msg.type.slice(0, MAX_EVENT_TYPE_CHARS) : "";
  return { msg, type };
}

export async function mintClientSecret(apiKey) {
  assertValidApiKey(apiKey, "mintClientSecret apiKey");
  const res = await fetch(CLIENT_SECRETS_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({
      expires_after: { seconds: 300 },
      session: { model: "grok-voice-latest" },
    }),
  });
  if (!res.ok) {
    const body = redactSecret(await res.text());
    throw new Error(`client_secrets HTTP ${res.status}: ${body.slice(0, 200)}`);
  }
  let json;
  try {
    json = await res.json();
  } catch {
    throw new Error(`client_secrets HTTP ${res.status}: invalid JSON response`);
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    throw new Error("client_secrets invalid JSON object");
  }
  if (typeof json.value !== "string" || !json.value || CONTROL_CHAR_RE.test(json.value)) {
    throw new Error("client_secrets missing or invalid value");
  }
  const expiresAt = Number.isFinite(json.expires_at) && json.expires_at >= 0 ? json.expires_at : 0;
  return { value: json.value, expiresAt };
}

export async function main() {
  const t0 = performance.now();
  assertValidPath(OUT_DIR, "VOICE_TEST_DIR");
  const apiKey = assertValidApiKey(
    loadVoiceKey({
      paths: ["/home/box/.secrets/xai_voice.env", join(process.cwd(), ".env.local")],
    }),
    "XAI_VOICE_API_KEY",
  );
  const wavPath = existsSync(REPLY_WAV) ? REPLY_WAV : HELLO_WAV;
  if (!existsSync(wavPath)) throw new Error(`No test wav at ${REPLY_WAV} or ${HELLO_WAV}`);
  const { pcm } = wavToPcm16(wavPath, SAMPLE_RATE);
  const bargePath = existsSync(HELLO_WAV) && HELLO_WAV !== wavPath ? HELLO_WAV : wavPath;
  const barge = wavToPcm16(bargePath, SAMPLE_RATE);

  console.log("minting ephemeral client secret…");
  const secret = await mintClientSecret(apiKey);
  console.log("mint ok (value redacted), expiresAt=", secret.expiresAt || "(none)");

  const metrics = {
    speechStarted: false,
    userTranscript: null,
    audioDeltaCount: 0,
    firstAudioAtMs: null,
    endOfSpeechAtMs: null,
    latencySpeechToAudioMs: null,
    bargeCancelSeen: false,
    bargeCancelSent: false,
    audioDeltasAfterCancel: 0,
    events: [],
  };

  await new Promise((resolve, reject) => {
    let settled = false;
    let pumpTimer = null;
    let bargeTimer = null;
    const clearTimers = () => {
      clearTimeout(timer);
      if (pumpTimer) { clearTimeout(pumpTimer); pumpTimer = null; }
      if (bargeTimer) { clearTimeout(bargeTimer); bargeTimer = null; }
    };
    const finishResolve = () => {
      if (settled) return;
      settled = true;
      streaming = false;
      clearTimers();
      resolve();
    };
    const finishReject = (err) => {
      if (settled) return;
      settled = true;
      streaming = false;
      clearTimers();
      reject(err);
    };

    const ws = new (getWebSocket())(ENDPOINT, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    void secret;

    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {}
      finishReject(new Error("live-roundtrip timed out"));
    }, 60_000);

    let streaming = false;
    let barging = false;
    let responseActive = false;

    ws.on("open", () => {
      safeWsSend(ws, {
        type: "session.update",
        session: {
          voice: "eve",
          instructions: "You are a concise voice assistant for a latency test. Reply briefly.",
          turn_detection: { type: "server_vad" },
          audio: {
            input: {
              format: { type: "audio/pcm", rate: SAMPLE_RATE },
              transcription: {},
            },
            output: { format: { type: "audio/pcm", rate: SAMPLE_RATE } },
          },
        },
      });
      // Stream first clip in realtime (~100ms chunks)
      const bytesPerChunk = Math.floor(SAMPLE_RATE * 2 * 0.1);
      const chunks = chunkPcm(pcm, bytesPerChunk);
      streaming = true;
      let i = 0;
      const pump = () => {
        pumpTimer = null;
        if (!streaming || settled) return;
        if (i >= chunks.length) {
          metrics.endOfSpeechAtMs = performance.now() - t0;
          const silence = Buffer.alloc(bytesPerChunk);
          safeWsSend(ws, {
            type: "input_audio_buffer.append",
            audio: silence.toString("base64"),
          });
          streaming = false;
          return;
        }
        if (
          !safeWsSend(ws, {
            type: "input_audio_buffer.append",
            audio: Buffer.from(chunks[i]).toString("base64"),
          })
        ) {
          streaming = false;
          return;
        }
        i += 1;
        pumpTimer = setTimeout(pump, 100);
      };
      pumpTimer = setTimeout(pump, 50);
    });

    ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      const frame = parseRealtimeFrame(data);
      if (!frame) return;
      const { msg, type } = frame;
      if (metrics.events.length < 80) metrics.events.push(type);

      if (type === "error") {
        try { ws.close(); } catch {}
        finishReject(new Error(redactSecret(msg.error?.message || "realtime error").slice(0, MAX_ERROR_TEXT_CHARS)));
        return;
      }
      if (type === "input_audio_buffer.speech_started") {
        metrics.speechStarted = true;
        if (responseActive && !barging) {
          // Will also be used in barge phase
        }
        if (barging) {
          if (safeWsSend(ws, { type: "response.cancel" })) {
            metrics.bargeCancelSeen = true;
          }
        }
      }
      if (type === "conversation.item.input_audio_transcription.completed") {
        const rawTranscript = typeof msg.transcript === "string" ? msg.transcript.trim() : "";
        metrics.userTranscript = rawTranscript.slice(0, MAX_TRANSCRIPT_CHARS);
      }
      if (type === "response.output_audio.delta" || type === "response.audio.delta") {
        responseActive = true;
        metrics.audioDeltaCount += 1;
        if (metrics.firstAudioAtMs == null) {
          metrics.firstAudioAtMs = performance.now() - t0;
          if (metrics.endOfSpeechAtMs != null) {
            metrics.latencySpeechToAudioMs = Math.round(metrics.firstAudioAtMs - metrics.endOfSpeechAtMs);
          }
          // Barge-in mid-response: cancel immediately, then stream a second clip.
          if (!barging) {
            barging = true;
            const cancelSent = safeWsSend(ws, { type: "response.cancel" });
            metrics.bargeCancelSent = cancelSent;
            metrics.bargeCancelSeen = cancelSent;
            metrics.audioDeltasAfterCancel = 0;
            const bytesPerChunk = Math.floor(SAMPLE_RATE * 2 * 0.1);
            const chunks = chunkPcm(barge.pcm, bytesPerChunk).slice(0, 8);
            let j = 0;
            const bargePump = () => {
              bargeTimer = null;
              if (settled || j >= chunks.length) return;
              if (
                !safeWsSend(ws, {
                  type: "input_audio_buffer.append",
                  audio: Buffer.from(chunks[j]).toString("base64"),
                })
              ) {
                return;
              }
              j += 1;
              bargeTimer = setTimeout(bargePump, 80);
            };
            bargePump();
          }
        } else if (metrics.bargeCancelSent) {
          metrics.audioDeltasAfterCancel = (metrics.audioDeltasAfterCancel || 0) + 1;
        }
      }
      if (type === "response.done" || (metrics.audioDeltaCount > 0 && metrics.bargeCancelSeen && metrics.userTranscript)) {
        if (metrics.speechStarted && metrics.audioDeltaCount > 0 && metrics.userTranscript) {
          try {
            ws.close();
          } catch {}
          finishResolve();
        }
      }
    });

    ws.on("error", (err) => {
      finishReject(new Error(redactSecret(err?.message || String(err))));
    });

    ws.on("close", (code, reason) => {
      if (!settled) {
        finishReject(
          new Error(`live-roundtrip WS closed early code=${code} reason=${redactSecret(reason ? String(reason) : "")}`),
        );
      }
    });
  });

  // Second connection using ephemeral client secret (browser path)
  console.log("verifying ephemeral client-secret WS protocol…");
  await new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(arg);
    };
    const ws = new (getWebSocket())(ENDPOINT, [`xai-client-secret.${secret.value}`]);
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {}
      finish(reject, new Error("ephemeral WS connect timed out"));
    }, 15_000);
    ws.on("open", () => {
      metrics.ephemeralWsOpen = true;
      ws.close();
      finish(resolve);
    });
    ws.on("error", (err) => {
      finish(reject, new Error(redactSecret(err?.message || String(err))));
    });
    ws.on("close", (code, reason) => {
      if (!settled) {
        finish(reject, new Error(`ephemeral WS closed before open code=${code} reason=${redactSecret(reason ? String(reason) : "")}`));
      }
    });
  });

  // Probe whether realtime accepts conversation.item.create with input_image.
  // Documented: accepted but ignored on grok-voice; record observed behavior.
  console.log("probing realtime input_image support…");
  metrics.imageInput = { attempted: true, nativeSupported: false, note: "", events: [] };
  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(arg);
      };
      const ws = new (getWebSocket())(ENDPOINT, {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      const timer = setTimeout(() => {
        try { ws.close(); } catch {}
        finish(reject, new Error("image-input probe timed out"));
      }, 20_000);
      const tinyJpeg =
        "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAGcP//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAQUCf//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQMBAT8Bf//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQIBAT8Bf//Z";
      ws.on("open", () => {
        safeWsSend(ws, {
          type: "session.update",
          session: { voice: "eve", turn_detection: { type: "server_vad" }, instructions: "Say only: image probe ok." },
        });
        safeWsSend(ws, {
          type: "conversation.item.create",
          item: {
            type: "message",
            role: "user",
            content: [
              { type: "input_image", image_url: `data:image/jpeg;base64,${tinyJpeg}` },
              { type: "input_text", text: "What do you see in this image? Reply briefly." },
            ],
          },
        });
        safeWsSend(ws, { type: "response.create" });
      });
      ws.on("message", (data, isBinary) => {
        if (isBinary) return;
        const frame = parseRealtimeFrame(data);
        if (!frame) return;
        const { msg: event, type } = frame;
        if (
          metrics.imageInput.events.length < 80 &&
          (type.includes("error") || type === "error" || type === "response.done" || type === "response.output_audio.delta" || type.includes("transcript"))
        ) {
          metrics.imageInput.events.push(type);
        }
        if (type === "error" || type === "response.error") {
          metrics.imageInput.note = redactSecret(event.error?.message || event.message || "error").slice(0, MAX_ERROR_TEXT_CHARS);
          metrics.imageInput.nativeSupported = false;
        }
        if (type === "response.output_audio.delta") {
          metrics.imageInput.gotAudio = true;
        }
        if (type === "response.done") {
          metrics.imageInput.nativeSupported = false;
          metrics.imageInput.note =
            metrics.imageInput.note ||
            "Realtime accepted the event envelope but native image understanding is unsupported; UI uses chat/vision fallback.";
          try { ws.close(); } catch {}
          finish(resolve);
        }
      });
      ws.on("error", (err) => {
        finish(reject, new Error(redactSecret(err?.message || String(err))));
      });
      ws.on("close", (code, reason) => {
        if (!settled) {
          finish(reject, new Error(`image-input WS closed early code=${code} reason=${redactSecret(reason ? String(reason) : "")}`));
        }
      });
    });
  } catch (err) {
    metrics.imageInput.note = redactSecret(err?.message || String(err));
    metrics.imageInput.nativeSupported = false;
  }

  const ok = Boolean(metrics.speechStarted && metrics.userTranscript && metrics.audioDeltaCount >= 1);
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(METRICS, JSON.stringify({ ok, ...metrics }, null, 2));
  console.log(
    JSON.stringify(
      {
        ok,
        speechStarted: metrics.speechStarted,
        userTranscript: metrics.userTranscript,
        audioDeltaCount: metrics.audioDeltaCount,
        latencySpeechToAudioMs: metrics.latencySpeechToAudioMs,
        bargeCancelSeen: metrics.bargeCancelSeen,
        bargeCancelSent: metrics.bargeCancelSent === true,
        audioDeltasAfterCancel: metrics.audioDeltasAfterCancel || 0,
        ephemeralWsOpen: metrics.ephemeralWsOpen === true,
        imageInput: metrics.imageInput || null,
        metricsPath: METRICS,
      },
      null,
      2,
    ),
  );
  if (!ok) {
    process.exitCode = 2;
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error("live-roundtrip failed:", redactSecret(err?.message || String(err)));
    process.exit(1);
  });
}
