#!/usr/bin/env node
/**
 * Live voice-integration verification against xAI.
 * Loads XAI_VOICE_API_KEY from env or /home/box/.secrets/xai_voice.env.
 * Never prints key values. Writes /workspace/voice-test/integration-verify.json
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import {
  MAX_API_KEY_CHARS,
  MAX_PATH_CHARS,
  MAX_PCM_BYTES,
  MAX_WAV_BYTES,
  chunkBase64,
  isMainModule,
  loadVoiceKey,
  redactSecret,
  safeWsSend,
} from './_harness_utils.mjs';

const require = createRequire(import.meta.url);
let _WebSocket;
function getWebSocket() {
  if (!_WebSocket) _WebSocket = require('ws');
  return _WebSocket;
}
const OUT = process.env.VOICE_TEST_DIR || '/workspace/voice-test';
const SAMPLE_RATE = 24000;

export const MAX_TEXT_CHARS = 4096;
export const MAX_TRANSCRIPT_CHARS = 16_384;
const MAX_DELTA_BASE64_CHARS = Math.ceil((MAX_PCM_BYTES * 4) / 3) + 16;
const ASCII_CTRL_RE = /[\x00-\x1f\x7f]/;

function assertValidKey(key, fnName) {
  if (typeof key !== 'string' || !key.trim()) {
    throw new TypeError(`${fnName} requires a non-empty API key`);
  }
  if (key.length > MAX_API_KEY_CHARS) {
    throw new RangeError(`${fnName} API key length ${key.length} exceeds cap ${MAX_API_KEY_CHARS}`);
  }
  if (ASCII_CTRL_RE.test(key)) {
    throw new TypeError(`${fnName} API key must not contain ASCII control characters`);
  }
}

export function assertSafePath(pathValue, label = 'path') {
  if (typeof pathValue !== 'string' || !pathValue.trim()) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  if (pathValue.length > MAX_PATH_CHARS) {
    throw new RangeError(`${label} length ${pathValue.length} exceeds cap ${MAX_PATH_CHARS}`);
  }
  if (ASCII_CTRL_RE.test(pathValue)) {
    throw new TypeError(`${label} must not contain ASCII control characters`);
  }
  return pathValue;
}

export async function mint(key) {
  assertValidKey(key, 'mint');
  const res = await fetch('https://api.x.ai/v1/realtime/client_secrets', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({ expires_after: { seconds: 180 } }),
  });
  const json = await res.json().catch(() => ({}));
  const value = typeof json?.value === 'string' && json.value.length > 0 ? json.value : null;
  return { status: res.status, hasValue: value !== null, value, expires_at: json?.expires_at ?? null };
}

export async function tts(key, text) {
  assertValidKey(key, 'tts');
  if (typeof text !== 'string' || !text.trim()) {
    throw new TypeError('tts requires non-empty text');
  }
  if (text.length > MAX_TEXT_CHARS) {
    throw new RangeError(`tts text length ${text.length} exceeds cap ${MAX_TEXT_CHARS}`);
  }
  const res = await fetch('https://api.x.ai/v1/tts', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({ text, voice_id: 'eve', language: 'en', output_format: { codec: 'wav', sample_rate: SAMPLE_RATE } }),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_WAV_BYTES) {
    throw new RangeError(`tts response size ${buf.length} exceeds cap ${MAX_WAV_BYTES}`);
  }
  return { status: res.status, bytes: buf.length, content_type: res.headers.get('content-type') };
}

export async function stt(key, wavPath) {
  assertValidKey(key, 'stt');
  if (typeof wavPath !== 'string' || !wavPath.trim()) {
    throw new TypeError('stt requires a non-empty wavPath');
  }
  if (wavPath.length > MAX_PATH_CHARS) {
    throw new RangeError(`stt wavPath length ${wavPath.length} exceeds cap ${MAX_PATH_CHARS}`);
  }
  if (ASCII_CTRL_RE.test(wavPath)) {
    throw new TypeError('stt wavPath must not contain ASCII control characters');
  }
  const st = statSync(wavPath);
  if (!st.isFile()) {
    throw new TypeError('stt wavPath is not a regular file');
  }
  if (st.size === 0) {
    throw new RangeError('stt wavPath file is empty');
  }
  if (st.size > MAX_WAV_BYTES) {
    throw new RangeError(`stt wavPath size ${st.size} exceeds cap ${MAX_WAV_BYTES}`);
  }
  const wav = readFileSync(wavPath);
  const form = new FormData();
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'prompt.wav');
  form.append('model', 'grok-voice-transcribe-2.0');
  const res = await fetch('https://api.x.ai/v1/stt', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(30_000),
    body: form,
  });
  const json = await res.json().catch(() => ({}));
  const text = typeof json?.text === 'string' && json.text.trim() ? json.text.slice(0, MAX_TRANSCRIPT_CHARS) : null;
  return { status: res.status, text, duration: json?.duration ?? null };
}

export async function captureOnlyRoundtrip(secret, pcm) {
  if (typeof secret !== 'string' || !secret.trim() || ASCII_CTRL_RE.test(secret)) {
    return { skipped: true, reason: 'client_secret_missing', transcript: null, forceAudioBytes: 0, events: [] };
  }
  if (!(pcm instanceof Uint8Array) || pcm.length === 0 || pcm.length > MAX_PCM_BYTES) {
    return { skipped: true, reason: 'invalid_pcm', transcript: null, forceAudioBytes: 0, events: [] };
  }
  const events = [];
  const pushEvent = (ev) => {
    if (typeof ev === 'string' && ev && events.length < 80) events.push(ev);
  };
  let transcript = null;
  let forceAudioBytes = 0;
  await new Promise((resolve) => {
    let settled = false;
    let cancelled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      cancelled = true;
      clearTimeout(timer);
      resolve();
    };
    const ws = new (getWebSocket())('wss://api.x.ai/v1/realtime?model=grok-voice-latest', {
      headers: { Authorization: `Bearer ${secret}` },
    });
    const timer = setTimeout(() => { try { ws.close(); } catch { /* ignore */ } done(); }, 25000);
    const send = (o) => safeWsSend(ws, o);
    let forceSent = false;
    let streamStarted = false;
    let responseDoneCount = 0;
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        if (forceSent) forceAudioBytes = Math.min(MAX_PCM_BYTES, forceAudioBytes + Buffer.from(data).length);
        return;
      }
      let msg;
      try { msg = JSON.parse(String(data)); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      pushEvent(msg.type);
      if (msg.type === 'response.done') responseDoneCount += 1;
      if (msg.type === 'session.created') {
        send({
          type: 'session.update',
          session: {
            voice: 'eve',
            instructions: 'Listen only. Do not answer unless force_message.',
            turn_detection: { type: 'server_vad' },
            audio: {
              input: { format: { type: 'audio/pcm', rate: SAMPLE_RATE } },
              output: { format: { type: 'audio/pcm', rate: SAMPLE_RATE } },
            },
          },
        });
      }
      if (msg.type === 'session.updated' && !streamStarted) {
        streamStarted = true;
        const silence = Buffer.alloc(SAMPLE_RATE * 2);
        (async () => {
          for (const part of [...chunkBase64(pcm, 4800), ...chunkBase64(silence, 4800)]) {
            if (cancelled || !send({ type: 'input_audio_buffer.append', audio: part })) return;
            await new Promise((r) => setTimeout(r, 95));
          }
          if (!cancelled) pushEvent('client.streamed');
        })().catch((err) => {
          pushEvent('stream_error:' + redactSecret(err?.message || err));
          done();
        });
      }
      if (msg.type === 'response.created' && !forceSent) {
        if (send({ type: 'response.cancel' })) {
          pushEvent('auto_cancelled');
        }
      }
      if (msg.type === 'conversation.item.input_audio_transcription.completed') {
        const rawTx = typeof msg.transcript === 'string' ? msg.transcript.trim().slice(0, MAX_TRANSCRIPT_CHARS) : '';
        transcript = rawTx;
        pushEvent('TX:' + transcript);
      }
      if (msg.type === 'response.done' && transcript && !forceSent) {
        const sent = send({
          type: 'conversation.item.create',
          item: {
            type: 'force_message',
            role: 'assistant',
            interruptible: true,
            content: [{ type: 'output_text', text: 'Heard you.' }],
          },
        });
        if (sent) {
          forceSent = true;
          pushEvent('force_sent');
        }
      }
      if (
        msg.type === 'response.output_audio.delta' &&
        typeof msg.delta === 'string' &&
        msg.delta.length > 0 &&
        msg.delta.length <= MAX_DELTA_BASE64_CHARS &&
        forceSent &&
        forceAudioBytes < MAX_PCM_BYTES
      ) {
        forceAudioBytes = Math.min(MAX_PCM_BYTES, forceAudioBytes + Buffer.from(msg.delta, 'base64').length);
      }
      if (msg.type === 'response.done' && forceSent && responseDoneCount >= 2) {
        try { ws.close(); } catch { /* ignore */ }
        done();
      }
      if (msg.type === 'error') pushEvent('ERR:' + redactSecret(msg.error?.message || ''));
    });
    ws.on('close', () => { done(); });
    ws.on('error', (err) => {
      pushEvent('ws_error:' + redactSecret(err?.message || ''));
      done();
    });
  });
  return { transcript, forceAudioBytes, events };
}

export async function main() {
  assertSafePath(OUT, 'VOICE_TEST_DIR');
  const key = loadVoiceKey();
  assertValidKey(key, 'main');
  mkdirSync(OUT, { recursive: true });
  const report = { at: new Date().toISOString(), zone: 'Africa/Lagos (UTC+1)', checks: {} };
  report.checks.client_secret = await mint(key);
  const secret = report.checks.client_secret.value;
  delete report.checks.client_secret.value;
  report.checks.tts = await tts(key, 'Integration speaking check.');
  const wav = join(OUT, 'prompt.wav');
  const pcmPath = join(OUT, 'prompt.pcm');
  if (!existsSync(wav)) throw new Error('missing prompt.wav — run scripts/voice/roundtrip.mjs first');
  if (!existsSync(pcmPath)) throw new Error('missing prompt.pcm — run scripts/voice/roundtrip.mjs first');
  report.checks.stt_rest = await stt(key, wav);
  const pcmStat = statSync(pcmPath);
  if (!pcmStat.isFile() || pcmStat.size === 0 || pcmStat.size > MAX_PCM_BYTES) {
    throw new RangeError(`prompt.pcm invalid or out of bounds (size=${pcmStat.size})`);
  }
  const pcm = readFileSync(pcmPath);
  report.checks.capture_only_then_force = await captureOnlyRoundtrip(secret, pcm);
  report.ok = Boolean(
    report.checks.client_secret.status === 200 &&
    report.checks.tts.status === 200 &&
    report.checks.tts.bytes > 1000 &&
    report.checks.stt_rest.status === 200 &&
    report.checks.stt_rest.text &&
    report.checks.capture_only_then_force.transcript &&
    report.checks.capture_only_then_force.forceAudioBytes > 1000,
  );
  writeFileSync(join(OUT, 'integration-verify.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 2);
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(JSON.stringify({ ok: false, error: redactSecret(err?.message || err) }));
    process.exit(1);
  });
}
