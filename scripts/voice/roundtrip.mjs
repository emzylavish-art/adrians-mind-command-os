#!/usr/bin/env node
/**
 * Phase-1 voice round-trip against xAI Realtime (Speech-to-Speech).
 * Loads XAI_VOICE_API_KEY from env, else /home/box/.secrets/xai_voice.env.
 * Never prints key values.
 *
 * Docs:
 * - https://docs.x.ai/developers/model-capabilities/audio/speech-to-speech
 * - https://docs.x.ai/developers/rest-api-reference/inference/voice
 * - https://docs.x.ai/developers/management-api-guide
 */
import { readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  MAX_API_KEY_CHARS,
  MAX_PATH_CHARS,
  MAX_PCM_BYTES,
  MAX_WAV_BYTES,
  chunkBase64,
  isMainModule,
  loadVoiceKey,
  pcm16ToWav,
  redactSecret,
  safeWsSend,
} from './_harness_utils.mjs';

const require = createRequire(import.meta.url);
let _WebSocket;
function getWebSocket() {
  if (!_WebSocket) _WebSocket = require('ws');
  return _WebSocket;
}

const ENDPOINT = 'wss://api.x.ai/v1/realtime?model=grok-voice-latest';
const MODEL = 'grok-voice-latest';
const SAMPLE_RATE = 24000;
const OUT_DIR = process.env.VOICE_TEST_DIR || '/workspace/voice-test';
const REPLY_WAV = join(OUT_DIR, 'reply.wav');
const PROMPT_WAV = join(OUT_DIR, 'prompt.wav');
const PROMPT_PCM = join(OUT_DIR, 'prompt.pcm');
const METRICS_JSON = join(OUT_DIR, 'roundtrip-metrics.json');

export const MAX_TEXT_CHARS = 4096;
export const MAX_TRANSCRIPT_CHARS = 16_384;
const MAX_WAV_BASE64_CHARS = Math.ceil((MAX_WAV_BYTES * 4) / 3) + 16;
const MAX_DELTA_BASE64_CHARS = Math.ceil((MAX_PCM_BYTES * 4) / 3) + 16;
const ASCII_CTRL_RE = /[\x00-\x1f\x7f]/;

function assertValidApiKey(apiKey, fnName) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) {
    throw new TypeError(`${fnName} requires a non-empty apiKey`);
  }
  if (apiKey.length > MAX_API_KEY_CHARS) {
    throw new RangeError(`${fnName} apiKey length ${apiKey.length} exceeds cap ${MAX_API_KEY_CHARS}`);
  }
  if (ASCII_CTRL_RE.test(apiKey)) {
    throw new TypeError(`${fnName} apiKey must not contain ASCII control characters`);
  }
}

export function assertSafeOutDir(dirPath, label = 'VOICE_TEST_DIR') {
  if (typeof dirPath !== 'string' || !dirPath.trim()) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  if (dirPath.length > MAX_PATH_CHARS) {
    throw new RangeError(`${label} length ${dirPath.length} exceeds cap ${MAX_PATH_CHARS}`);
  }
  if (ASCII_CTRL_RE.test(dirPath)) {
    throw new TypeError(`${label} must not contain ASCII control characters`);
  }
  return dirPath;
}

export async function synthesizePromptPcm(apiKey, text) {
  assertValidApiKey(apiKey, 'synthesizePromptPcm');
  if (typeof text !== 'string' || !text.trim()) {
    throw new TypeError('synthesizePromptPcm requires non-empty text');
  }
  if (text.length > MAX_TEXT_CHARS) {
    throw new RangeError(`synthesizePromptPcm text length ${text.length} exceeds cap ${MAX_TEXT_CHARS}`);
  }
  const ttsRes = await fetch('https://api.x.ai/v1/tts', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({
      text,
      voice_id: 'eve',
      language: 'en',
      output_format: { codec: 'wav', sample_rate: SAMPLE_RATE },
    }),
  });
  if (!ttsRes.ok) {
    const errText = await ttsRes.text();
    throw new Error(`TTS failed HTTP ${ttsRes.status}: ${redactSecret(errText).slice(0, 400)}`);
  }
  const contentType = ttsRes.headers.get('content-type') || '';
  let wavBytes;
  if (contentType.includes('application/json')) {
    let j;
    try {
      j = await ttsRes.json();
    } catch {
      throw new Error('TTS returned invalid JSON');
    }
    if (typeof j?.audio !== 'string' || !j.audio) throw new Error('TTS JSON missing audio field');
    if (j.audio.length > MAX_WAV_BASE64_CHARS) {
      throw new RangeError(`TTS JSON audio base64 length ${j.audio.length} exceeds cap ${MAX_WAV_BASE64_CHARS}`);
    }
    wavBytes = Buffer.from(j.audio, 'base64');
  } else {
    wavBytes = Buffer.from(await ttsRes.arrayBuffer());
  }
  if (wavBytes.length === 0) {
    throw new Error('TTS returned empty audio payload');
  }
  if (wavBytes.length > MAX_WAV_BYTES) {
    throw new RangeError(`TTS audio payload size ${wavBytes.length} exceeds cap ${MAX_WAV_BYTES}`);
  }
  assertSafeOutDir(OUT_DIR, 'VOICE_TEST_DIR');
  mkdirSync(OUT_DIR, { recursive: true });
  const rawTts = join(OUT_DIR, 'prompt-tts.bin');
  writeFileSync(rawTts, wavBytes);
  const ff = spawnSync(
    'ffmpeg',
    ['-y', '-i', rawTts, '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', PROMPT_PCM],
    { encoding: 'utf8', timeout: 30_000 },
  );
  if (ff.error) {
    throw new Error(`ffmpeg spawn failed: ${redactSecret(ff.error.message || ff.error)}`);
  }
  if (ff.status !== 0) {
    throw new Error(`ffmpeg decode failed: ${redactSecret((ff.stderr || '').slice(-400))}`);
  }
  const st = statSync(PROMPT_PCM);
  if (!st.isFile() || st.size === 0) {
    throw new Error('ffmpeg decoded empty PCM output');
  }
  if (st.size > MAX_PCM_BYTES) {
    throw new RangeError(`decoded prompt PCM size ${st.size} exceeds cap ${MAX_PCM_BYTES}`);
  }
  const pcm = readFileSync(PROMPT_PCM);
  if (pcm.length === 0) {
    throw new Error('ffmpeg decoded empty PCM output');
  }
  if (pcm.length > MAX_PCM_BYTES) {
    throw new RangeError(`decoded prompt PCM size ${pcm.length} exceeds cap ${MAX_PCM_BYTES}`);
  }
  writeFileSync(PROMPT_WAV, pcm16ToWav(pcm, SAMPLE_RATE));
  return pcm;
}

export async function run() {
  assertSafeOutDir(OUT_DIR, 'VOICE_TEST_DIR');
  const apiKey = loadVoiceKey();
  assertValidApiKey(apiKey, 'run');
  mkdirSync(OUT_DIR, { recursive: true });

  const promptText = process.env.VOICE_PROMPT_TEXT || 'Say hello in one word.';
  console.log(JSON.stringify({ step: 'tts_prompt', text: promptText, model: MODEL, endpoint: ENDPOINT }));
  const promptPcm = await synthesizePromptPcm(apiKey, promptText);
  const promptMs = Math.round((promptPcm.length / 2 / SAMPLE_RATE) * 1000);
  console.log(JSON.stringify({ step: 'prompt_ready', pcm_bytes: promptPcm.length, duration_ms: promptMs, path: PROMPT_WAV }));

  const chunks = chunkBase64(promptPcm, 4800);
  const silence = Buffer.alloc(Math.floor(SAMPLE_RATE * 2 * 0.5));
  const silenceChunks = chunkBase64(silence, 4800);

  const tConnectStart = performance.now();
  let tFirstAudioByte = null;
  let tResponseDone = null;
  const audioParts = [];
  let audioBytes = 0;
  const eventTypes = [];
  const pushEventType = (t) => {
    if (typeof t === 'string' && t && eventTypes.length < 80) eventTypes.push(t);
  };
  const appendAudio = (buf) => {
    if (!buf || buf.length === 0) return;
    const remaining = MAX_PCM_BYTES - audioBytes;
    if (remaining <= 0) return;
    const slice = buf.length > remaining ? buf.subarray(0, remaining - (remaining % 2)) : buf;
    if (slice.length === 0) return;
    if (tFirstAudioByte == null) tFirstAudioByte = performance.now();
    audioParts.push(slice);
    audioBytes += slice.length;
  };
  let errEvent = null;
  let outputTranscript = '';
  let sessionReady = false;
  let audioSent = false;

  await new Promise((resolve, reject) => {
    let settled = false;
    const finishResolve = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve();
    };
    const finishReject = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(err);
    };

    const ws = new (getWebSocket())(ENDPOINT, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const timeout = setTimeout(() => {
      try { ws.close(); } catch { /* ignore */ }
      finishReject(new Error(`roundtrip timeout 45000ms events=${eventTypes.join(',')}`));
    }, 45000);

    const send = (obj) => safeWsSend(ws, obj);

    const sendAudioTurn = () => {
      if (audioSent) return;
      audioSent = true;
      for (const delta of chunks) {
        if (!send({ type: 'input_audio_buffer.append', audio: delta })) return;
      }
      for (const delta of silenceChunks) {
        if (!send({ type: 'input_audio_buffer.append', audio: delta })) return;
      }
      if (!send({ type: 'input_audio_buffer.commit' })) return;
      if (!send({ type: 'response.create' })) return;
      pushEventType('client.audio_committed');
    };

    ws.on('open', () => {
      pushEventType('ws.open');
    });

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        if (audioBytes < MAX_PCM_BYTES) appendAudio(Buffer.from(data));
        return;
      }
      let event;
      try { event = JSON.parse(String(data)); } catch { return; }
      if (!event || typeof event !== 'object') return;
      pushEventType(event.type);

      if (event.type === 'error') {
        errEvent = {
          code: event.error?.code || event.code || null,
          message: redactSecret(event.error?.message || event.message || 'realtime error'),
        };
      }

      if (event.type === 'session.created') {
        send({
          type: 'session.update',
          session: {
            voice: 'eve',
            instructions: 'You are a terse assistant. Reply with a single short spoken word.',
            turn_detection: null,
            audio: {
              input: { format: { type: 'audio/pcm', rate: SAMPLE_RATE } },
              output: { format: { type: 'audio/pcm', rate: SAMPLE_RATE } },
            },
          },
        });
      }

      if (event.type === 'session.updated') {
        sessionReady = true;
        sendAudioTurn();
      }

      if (event.type === 'response.output_audio.delta' || event.type === 'response.audio.delta') {
        if (
          audioBytes < MAX_PCM_BYTES &&
          typeof event.delta === 'string' &&
          event.delta.length > 0 &&
          event.delta.length <= MAX_DELTA_BASE64_CHARS
        ) {
          appendAudio(Buffer.from(event.delta, 'base64'));
        }
      }
      if (event.type === 'response.output_audio_transcript.delta' || event.type === 'response.audio_transcript.delta') {
        if (typeof event.delta === 'string' && outputTranscript.length < MAX_TRANSCRIPT_CHARS) {
          outputTranscript = (outputTranscript + event.delta).slice(0, MAX_TRANSCRIPT_CHARS);
        }
      }
      if (event.type === 'response.output_audio_transcript.done' || event.type === 'response.audio_transcript.done') {
        if (typeof event.transcript === 'string' && event.transcript) {
          outputTranscript = event.transcript.slice(0, MAX_TRANSCRIPT_CHARS);
        }
      }
      if (event.type === 'response.done') {
        tResponseDone = performance.now();
        try { ws.close(); } catch { /* ignore */ }
        finishResolve();
      }
    });

    ws.on('error', (e) => {
      finishReject(new Error(redactSecret(e?.message || e || 'websocket error')));
    });

    ws.on('close', (code, reason) => {
      if (tResponseDone == null && audioParts.length) {
        tResponseDone = performance.now();
        finishResolve();
      } else if (!settled) {
        const why = redactSecret(reason ? String(reason) : '');
        finishReject(new Error(`websocket closed early code=${code} reason=${why} events=${eventTypes.join(',')}`));
      }
    });
  });

  if (errEvent && !audioParts.length) {
    throw new Error(`voice error: ${JSON.stringify(errEvent)}`);
  }
  if (!audioParts.length) {
    throw new Error(`no audio received; sessionReady=${sessionReady}; events=${eventTypes.join(',')}`);
  }

  const pcmOut = Buffer.concat(audioParts);
  writeFileSync(REPLY_WAV, pcm16ToWav(pcmOut, SAMPLE_RATE));

  const metrics = {
    endpoint: ENDPOINT,
    model: MODEL,
    prompt_path: PROMPT_WAV,
    reply_path: REPLY_WAV,
    prompt_duration_ms: promptMs,
    reply_pcm_bytes: pcmOut.length,
    reply_duration_ms: Math.round((pcmOut.length / 2 / SAMPLE_RATE) * 1000),
    time_to_first_audio_byte_ms: tFirstAudioByte == null ? null : Math.round(tFirstAudioByte - tConnectStart),
    total_round_trip_ms: tResponseDone == null ? null : Math.round(tResponseDone - tConnectStart),
    output_transcript: outputTranscript,
    event_types: eventTypes.slice(0, 60),
    error: errEvent,
    measured_at: new Date().toISOString(),
    docs: [
      'https://docs.x.ai/developers/model-capabilities/audio/speech-to-speech',
      'https://docs.x.ai/developers/rest-api-reference/inference/voice',
      'https://docs.x.ai/developers/management-api-guide',
    ],
  };
  writeFileSync(METRICS_JSON, JSON.stringify(metrics, null, 2));
  console.log(JSON.stringify({ step: 'done', ...metrics }, null, 2));
}

if (isMainModule(import.meta.url)) {
  run().catch((e) => {
    console.error(JSON.stringify({ step: 'failed', error: redactSecret(e?.message || e) }));
    process.exit(1);
  });
}
